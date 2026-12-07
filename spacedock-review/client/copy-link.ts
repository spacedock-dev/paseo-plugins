import type { ToastApi } from "@getpaseo/plugin/client/ui";

export const LINK_COPIED = "Link copied";
export const COPY_FAILED = "Could not copy the link. Open the review in your browser and copy its address there.";

/**
 * Copies a review's share link to the clipboard and says how it went. The link is copied as the review
 * was opened with it, so the person it goes to gets the same review. Never throws: a refused copy is
 * an error toast. Returns whether the copy went through.
 */
export async function copyShareLink(
  shareUrl: string,
  copyText: (text: string) => Promise<void>,
  toast: Pick<ToastApi, "show" | "error">,
): Promise<boolean> {
  try {
    await copyText(shareUrl);
  } catch {
    toast.error(COPY_FAILED);
    return false;
  }
  toast.show(LINK_COPIED, { variant: "success" });
  return true;
}
