// SPDX-License-Identifier: MPL-2.0
const ids = new URLSearchParams(location.search).getAll('projekt');
export const projectMode = ids.length > 0;
export class ProjectError extends Error {}

async function download(url: URL, config: boolean) {
  let response: Response;
  try {
    response = await fetch(url, {
      mode: 'same-origin',
      redirect: 'error',
      cache: config ? 'no-store' : 'default',
    });
  } catch {
    throw new ProjectError('Hämtningen misslyckades. Kontrollera anslutningen och försök igen.');
  }
  if (!response.ok) {
    throw new ProjectError(config ? 'Projektet kunde inte hämtas.' : 'Projektmodellen kunde inte hämtas.');
  }
  return response;
}

async function readProject() {
  const [id] = ids;
  if (ids.length !== 1 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) {
    throw new ProjectError('Projektlänken är ogiltig.');
  }
  const folder = new URL(`./projekt/${id}/`, location.href);
  const response = await download(new URL('projekt.json', folder), true);
  const config: { name?: unknown; model?: unknown } | null = await response.json().catch(() => null);
  // Only a single versioned filename, never a URL or an encoded path.
  if (typeof config?.name !== 'string' || !config.name.trim() ||
      typeof config.model !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]*[-_]r\d+\.ifc$/iu.test(config.model)) {
    throw new ProjectError('Projektinformationen är ogiltig. Kontrollera projektnamn och modellrevision.');
  }
  const model: string = config.model;
  return {
    name: config.name.trim(),
    file: {
      name: model,
      async arrayBuffer() {
        const result = await download(new URL(model, folder), false);
        const buffer = await result.arrayBuffer().catch(() => {
          throw new ProjectError('Hämtningen av projektmodellen avbröts.');
        });
        if (!buffer.byteLength) throw new ProjectError('Projektmodellen är tom.');
        return buffer;
      },
    },
  };
}

export function startProjectViewer(load: (file: Pick<File, 'name' | 'arrayBuffer'>) => Promise<void>) {
  const title = document.getElementById('start-title')!;
  const retry = document.getElementById('retry-project')!;
  const status = document.getElementById('status')!;
  const workspace = document.getElementById('workspace')!;
  async function start() {
    retry.hidden = true;
    title.textContent = 'Projektmodell';
    status.textContent = 'Hämtar projektinformation…';
    try {
      const project = await readProject();
      title.textContent = project.name;
      document.title = project.name + ' – Infralogg';
      await load(project.file);
    } catch (error) {
      status.textContent = error instanceof ProjectError ? error.message : 'Projektet kunde inte öppnas.';
    }
    // The shared loader returns to the start page on invalid IFC or empty geometry.
    retry.hidden = !workspace.hidden;
  }
  retry.addEventListener('click', () => { if (!retry.hidden) void start(); });
  void start();
}
