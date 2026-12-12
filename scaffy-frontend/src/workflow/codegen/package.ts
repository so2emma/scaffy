import JSZip from 'jszip';

/** Folder name the backend uses for the project root inside the zip. Mirrors SpringBootCodeGenerator.toSnakeCase. */
export function projectFolder(projectName: string): string {
  return projectName.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase() || 'project';
}

/** Adds workflow files to a generated project zip, placing them next to its pom.xml. */
export async function mergeIntoProjectZip(
  zipData: Blob | ArrayBuffer,
  files: Record<string, string>,
  fallbackRoot: string,
  replacements?: { from: string; to: string }[],
): Promise<Blob> {
  const zip = await JSZip.loadAsync(zipData);
  const poms = Object.keys(zip.files).filter((p) => p === 'pom.xml' || p.endsWith('/pom.xml'));
  poms.sort((a, b) => a.length - b.length);
  const root = poms.length ? poms[0].slice(0, -'pom.xml'.length) : `${fallbackRoot}/`;
  for (const [path, content] of Object.entries(files)) zip.file(root + path, content);
  if (replacements && replacements.length > 0) {
    const entries = Object.values(zip.files).filter((entry) => !entry.dir);
    for (const entry of entries) {
      let text = await entry.async('string');
      let changed = false;
      for (const rep of replacements) {
        if (rep.from && text.includes(rep.from)) {
          text = text.replaceAll(rep.from, rep.to);
          changed = true;
        }
      }
      if (changed) zip.file(entry.name, text);
    }
  }
  return zip.generateAsync({ type: 'blob' });
}

export async function workflowOnlyZip(files: Record<string, string>, root: string): Promise<Blob> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(files)) zip.file(`${root}/${path}`, content);
  return zip.generateAsync({ type: 'blob' });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
