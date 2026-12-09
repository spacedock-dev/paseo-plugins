// What this version of the plugin offers, read by the client and the server alike.
//
// PAIRING: on. Home shows the pairing button, block and account; agents get the spacedock_review_pair tool;
// pairing cards draw; the daemon answers the pair.* calls. Pairing runs over the service's own API, with no
// rr command.
//
// DECIDING: off. The review panel shows no Decide control, so no one reaches "Decide on the page" from
// Paseo. The code stays for the release that turns it on.
export const PAIRING: boolean = true;
export const DECIDING: boolean = false;
