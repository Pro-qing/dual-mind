import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { processIdentity, type ProcessIdentity } from '../execution/processTree';
import { RecoveryStore } from '../execution/recovery';
import { OperationError } from '../shared/errors';
import type { TaskGitWorkspace } from '../shared/execution';
import { refsOverlap } from './branchNames';
import { localPathKey, sameLocalPath } from './pathIdentity';

export type WorkspaceResource = { directory: string } | { commonDir: string; ref: string };

export function checkoutResources(record: TaskGitWorkspace): WorkspaceResource[] {
  const resources: WorkspaceResource[] = [{ directory: record.directory }];
  if (record.graph) {
    for (const repo of record.graph.repositories) {
      if (!repo.checkout) {
        continue;
      }
      resources.push({ directory: repo.checkout.directory });
      if (repo.branch) {
        resources.push({ commonDir: repo.checkout.commonDir, ref: `refs/heads/${repo.branch}` });
      }
    }
  } else if (record.branch && record.branch !== '(detached HEAD)') {
    resources.push({ commonDir: record.commonDir, ref: `refs/heads/${record.branch}` });
  }
  return resources;
}
interface Owner {
  taskId: string;
  taskName: string;
  runId?: string;
  recoveryDirectory?: string;
}
interface Claim extends Owner {
  leaseId: string;
  host?: ProcessIdentity;
  resources: WorkspaceResource[];
  reservation?: true;
}

function within(parent: string, child: string) {
  const tail = relative(localPathKey(parent), localPathKey(child));
  return tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail);
}

function overlap(left: WorkspaceResource, right: WorkspaceResource) {
  if ('directory' in left) {
    return (
      'directory' in right &&
      (within(left.directory, right.directory) || within(right.directory, left.directory))
    );
  }
  return (
    'ref' in right &&
    sameLocalPath(left.commonDir, right.commonDir) &&
    refsOverlap(left.ref, right.ref)
  );
}

let selfIdentity: ProcessIdentity | undefined;
async function identify(pid: number) {
  if (pid !== process.pid) {
    return processIdentity(pid);
  }
  return (selfIdentity ??= await processIdentity(pid));
}

async function ownerAlive(host: ProcessIdentity) {
  const current = await identify(host.pid);
  return Boolean(
    current &&
    current.created === host.created &&
    current.boot === host.boot &&
    (host.uptime === undefined || current.uptime === undefined || current.uptime >= host.uptime),
  );
}

export async function liveRunOwner(folder: string, runId: string) {
  for (const { claim } of await readClaims(folder)) {
    if (claim.runId === runId && claim.host && (await ownerAlive(claim.host))) {
      return true;
    }
  }
  return false;
}

async function readClaims(folder: string) {
  const result: { file: string; claim: Claim }[] = [];
  const names = await readdir(folder).catch((error) => {
    if (error.code === 'ENOENT') {
      return [] as string[];
    }
    throw error;
  });
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) {
      continue;
    }
    const file = join(folder, name);
    try {
      const claim = JSON.parse(await readFile(file, 'utf8')) as Claim;
      if (!claim.leaseId || !claim.taskId || !Array.isArray(claim.resources)) {
        throw new OperationError('storageFailed');
      }
      result.push({ file, claim });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
  }
  return result;
}

async function releaseAfterCrash(claim: Claim, deleting = false) {
  if (!claim.runId || !claim.recoveryDirectory) {
    return true;
  }
  try {
    const recovery = await new RecoveryStore(claim.recoveryDirectory, claim.runId).load();
    return (
      (deleting || recovery?.state.summary.status !== 'paused') &&
      !recovery?.operations.some(
        (op) =>
          (op.kind === 'command' || op.kind === 'environment') &&
          ['started', 'unknown'].includes(op.status) &&
          op.cleanup !== 'confirmed',
      )
    );
  } catch {
    return false;
  }
}

/** Publish before checking peers. Concurrent overlapping attempts can both retry, but cannot both proceed. */
export class WorkspaceClaim {
  private readonly leaseId = randomUUID();
  private readonly files = new Map<string, Claim>();
  private readonly inherited = new Map<string, Claim>();
  private readonly resources = new Map<string, WorkspaceResource>();
  constructor(
    private readonly folder: string,
    private readonly owner: Owner,
  ) {}

  async extend(resources: WorkspaceResource[], deletingRuns?: ReadonlySet<string>) {
    const additions = resources.filter((entry) => !this.resources.has(JSON.stringify(entry)));
    if (this.files.size && !additions.length) {
      return;
    }
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const host = await identify(process.pid);
    if (!host) {
      throw new OperationError('storageFailed');
    }
    const claim = { ...this.owner, leaseId: this.leaseId, host, resources: additions };
    const file = join(this.folder, `${randomUUID()}.json`);
    await this.write(file, claim);
    try {
      const inherited = await this.check(claim, deletingRuns);
      inherited.forEach((previous, path) => this.inherited.set(path, previous));
      this.files.set(file, claim);
      additions.forEach((resource) => this.resources.set(JSON.stringify(resource), resource));
    } catch (error) {
      await rm(file, { force: true });
      throw error;
    }
  }

  private async check(candidate: Claim, deletingRuns?: ReadonlySet<string>) {
    const inherited = new Map<string, Claim>();
    for (const { file, claim } of await readClaims(this.folder)) {
      if (
        claim.leaseId === this.leaseId ||
        (claim.reservation && claim.taskId === candidate.taskId)
      ) {
        continue;
      }
      const collision = candidate.resources.find((entry) =>
        claim.resources.some((other) => overlap(entry, other)),
      );
      if (!collision && claim.taskId !== candidate.taskId) {
        continue;
      }
      const inactive = !claim.host || !(await ownerAlive(claim.host));
      const sameTask = claim.taskId === candidate.taskId;
      if (
        inactive &&
        !claim.reservation &&
        sameTask &&
        claim.runId &&
        deletingRuns?.has(claim.runId)
      ) {
        if (!(await releaseAfterCrash(claim, true))) {
          throw new OperationError('shutdownUnconfirmed');
        }
        inherited.set(file, claim);
        continue;
      }
      if (
        inactive &&
        sameTask &&
        candidate.runId &&
        candidate.runId === claim.runId &&
        !claim.reservation
      ) {
        inherited.set(file, claim);
        continue;
      }
      if (claim.host && inactive && (await releaseAfterCrash(claim))) {
        await rm(file, { force: true });
        continue;
      }
      const label =
        collision &&
        ('directory' in collision
          ? collision.directory
          : `${collision.ref} (${collision.commonDir})`);
      throw new OperationError('workspaceOccupied', {
        task: claim.taskName,
        ownerTaskId: claim.taskId,
        resource: label || candidate.taskId,
      });
    }
    return inherited;
  }

  async reserve(ref: WorkspaceResource) {
    const previous = (await readClaims(this.folder)).find(
      ({ claim }) =>
        claim.reservation &&
        claim.taskId === this.owner.taskId &&
        claim.resources.some((entry) => overlap(ref, entry)),
    );
    if (previous) {
      return;
    }
    await this.extend([ref]);
    // The live lease covers the ref until the persistent reservation has been published.
    await this.write(join(this.folder, `${randomUUID()}.json`), {
      ...this.owner,
      leaseId: this.leaseId,
      resources: [ref],
      reservation: true,
    });
  }

  async release(hold = false) {
    const files = new Map([...this.inherited, ...this.files]);
    if (hold && this.files.size) {
      const [file, claim] = this.files.entries().next().value!;
      const resources = new Map<string, WorkspaceResource>();
      for (const previous of files.values()) {
        for (const resource of previous.resources) {
          resources.set(JSON.stringify(resource), resource);
        }
      }
      await this.write(file, { ...claim, resources: [...resources.values()], host: undefined });
      files.delete(file);
    }
    for (const file of files.keys()) {
      await rm(file, { force: true });
    }
  }

  private async write(file: string, claim: Claim) {
    const pending = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(pending, JSON.stringify(claim), { flag: 'wx', mode: 0o600 });
      await rename(pending, file);
    } finally {
      await rm(pending, { force: true });
    }
  }
}

export async function releaseBranchReservation(folder: string, taskId: string) {
  for (const { file, claim } of await readClaims(folder)) {
    if (claim.reservation && claim.taskId === taskId) {
      await rm(file, { force: true });
    }
  }
}

export async function reservedBranches(folder: string, commonDir: string) {
  return (await readClaims(folder)).flatMap(({ claim }) =>
    claim.reservation
      ? claim.resources.flatMap((resource) =>
          'ref' in resource && sameLocalPath(resource.commonDir, commonDir)
            ? [resource.ref.slice('refs/heads/'.length)]
            : [],
        )
      : [],
  );
}
