import { basename, join } from "../../lib/path";
import { watched } from "../../lib/progress";

// Resolve the same physical file for in-app, external playback and subtitle search.
export function selectPlayback(dir: string, files: string[], selection: string, resume: string | undefined, pending: boolean) {
  const primaryVideoName = pending ? undefined : files.find(name => join(dir, name) === selection)
    ?? (resume && files.includes(basename(resume)) ? basename(resume) : undefined)
    ?? files.find(name => watched(join(dir, name)) < 1) ?? files[0];
  return { primaryVideoName, playbackPath: primaryVideoName ? join(dir, primaryVideoName) : "" };
}

export function launchPlayback(dir: string, file: string, open: (dir: string, name: string, origin: null) => void) {
  if (dir && file) open(dir, file, null);
}
