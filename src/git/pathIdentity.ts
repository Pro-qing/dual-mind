export function localPathKey(absolutePath: string, platform = process.platform): string {
  if (platform === 'win32' && /^[a-z]:[\\/]/i.test(absolutePath)) {
    return absolutePath.charAt(0).toUpperCase() + absolutePath.slice(1);
  }
  return absolutePath;
}

export function sameLocalPath(left: string, right: string): boolean {
  return localPathKey(left) === localPathKey(right);
}
