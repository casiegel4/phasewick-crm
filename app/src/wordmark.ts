const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The product name for the logo lockup. A name ending in "wick" (Phasewick) becomes two solid-color spans; any other name stays plain text. */
export function wordmarkHtml(name: string): string {
  const m = /^(.+)(wick)$/i.exec(name);
  return m ? `<span class="wm-a">${esc(m[1])}</span><span class="wm-b">${esc(m[2])}</span>` : esc(name);
}
