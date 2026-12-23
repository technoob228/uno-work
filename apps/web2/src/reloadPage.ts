/** Loads the page again. A module of its own, so a test can watch it instead of losing its page. */
export function reloadPage(): void {
  window.location.reload();
}
