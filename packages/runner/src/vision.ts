export interface VisualCandidate {
  element: string;
  issue: "text-overflow";
  confirmed: false;
  source: "DOM-geometry (not VLM)";
  bounds: { x: number; y: number; width: number; height: number };
}
export function inspectOverflow(root: ParentNode): VisualCandidate[] {
  return [...root.querySelectorAll<HTMLElement>("[data-check-overflow]")].flatMap(element => {
    const style = getComputedStyle(element);
    if (style.overflowX === "auto" || style.overflowX === "scroll" || style.textOverflow === "ellipsis") return [];
    if (element.scrollWidth <= element.clientWidth + 1) return [];
    const { x, y, width, height } = element.getBoundingClientRect();
    return [{ element: element.dataset.checkOverflow ?? element.tagName,
      issue: "text-overflow" as const, confirmed: false as const,
      source: "DOM-geometry (not VLM)" as const, bounds: { x, y, width, height } }];
  });
}
