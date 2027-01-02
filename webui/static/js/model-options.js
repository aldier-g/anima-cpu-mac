// Friendly names without changing the filenames used by the engine and API.
export const modelLabel = m => ({"anima-q4.gguf":"Anima Turbo v1.1", "kirazuri-v4-turbo4-q4km.gguf":"Kirazuri v4 Turbo (4 steps)"})[m] || m;
export function modelOptions(installed, current, missingLabel) {
  const options = installed.map(m => [m, modelLabel(m)]);
  return !installed.includes(current) && installed.length ? [[current, `${modelLabel(current)} (${missingLabel})`], ...options] : options;
}
export const canChooseModel = (installed, current) => installed.length > 1 || (installed.length > 0 && !installed.includes(current));
