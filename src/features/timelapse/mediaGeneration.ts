// Untagged names belong to recordings made before generation-aware cleanup.
export function mediaFileName(stem: string, generation: number, extension: 'mp4' | 'webm') {
  return `${stem}-g${generation ?? 0}.${extension}`;
}

export function mediaGeneration(name: string): number {
  return Number(/-g(\d+)\.(?:mp4|webm)$/.exec(name)?.[1] ?? 0);
}
