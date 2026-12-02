export function stripMarkdown(text: string): string {
  if (!text || typeof text !== "string") return text;
  let out = text;

  out = out.replace(/\[([^\]]*)\]\(([^)]+)\)/g, "$1 ($2)");
  out = out.replace(/```[\w-]*[ \t]*\r?\n?/g, "");
  out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
  out = out.replace(/__([^_]+)__/g, "$1");
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/gm, "$1$2");
  out = out.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/gm, "$1$2");
  out = out.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
  out = out.replace(/^([ \t]*)\*[ \t]+/gm, "$1- ");
  out = out.replace(/[*`]/g, "");

  return out;
}
