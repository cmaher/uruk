/** Closes the `<details>` dropdown holding `el` once an item in it is chosen. */
export function closeMenu(el: Element): void {
	el.closest("details")?.removeAttribute("open");
}
