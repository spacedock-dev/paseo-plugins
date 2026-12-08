// What this version of the plugin offers. One switch for pairing and deciding, read by the client and the
// server alike.
//
// Off in 0.1.0: the plugin reads and comments anonymously only. While it is off, no person or agent can
// start pairing or reach "Decide on the page": Home shows no pairing button, block or account, the review
// panel shows no Decide control, agents get no spacedock_review_pair tool, stored pairing cards draw
// nothing, and the daemon answers none of the pair.* calls. The code stays for the release that turns it on.
export const PAIRING_AND_DECIDING: boolean = false;
