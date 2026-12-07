import { verifyBundledPackage } from './verify-bundled-package.mjs';
import { loadManifest, verifyPrepared } from './bundled-tools.mjs';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { createVSIX } from '@vscode/vsce';

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const packagePath =
  process.env.DUAL_MIND_PACKAGE_PATH || `release/${manifest.name}-${manifest.version}.vsix`;
await mkdir(dirname(packagePath), { recursive: true });
const staging = await mkdtemp(join(dirname(packagePath), '.dualmind-package-'));
try {
  const candidate = join(staging, basename(packagePath));
  await createVSIX({
    packagePath: candidate,
    githubBranch: process.env.DUAL_MIND_RELEASE_REF,
    dependencies: false,
  });
  const tools = await loadManifest();
  await verifyPrepared(tools);
  const checked = await verifyBundledPackage(candidate, tools);
  await rename(candidate, packagePath);
  console.log('Verified bundled VSIX tools:', checked);
} finally {
  await rm(staging, { recursive: true, force: true });
}
