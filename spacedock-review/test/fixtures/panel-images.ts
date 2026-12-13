// Fixtures for images in the Review panel, one per case of Review Web's format list (rows `image` and
// `image-align`). Every picture, path, host and sentence here is demo data.
import { deflateSync } from "node:zlib";
import type { ReviewImage } from "../../shared/review";

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}

/** A real PNG of one flat colour, `width` by `height` pixels, base64. */
export function pngBase64(width: number, height: number): string {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x6b)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

/** A 1 by 1 JPEG, base64. */
const JPEG_1X1 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////" +
  "wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

export const CHART: ReviewImage = {
  uri: "images/chart.png",
  mediaType: "image/png",
  width: 640,
  height: 320,
  bytes: pngBase64(640, 320),
};
export const PHOTO: ReviewImage = { uri: "images/photo.jpg", mediaType: "image/jpeg", width: 1, height: 1, bytes: JPEG_1X1 };
/** A GIF89a, 32 by 16: a red frame then a blue one, 400 ms each, looping forever. */
export const GIF_TWO_FRAME =
  "R0lGODlhIAAQAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAKAAAACH/C0ltYWdlTWFnaWNrDmdhbW1hPTAuNDU0NTQ1ACwAAAAAIAAQAAACFISPqcvtD6OctNqLs968+w+G4kgVACH5BAAoAAAAIf8LSW1hZ2VNYWdpY2sOZ2FtbWE9MC40NTQ1NDUALAAAAAAgABAAgAAA/wAAAAIUhI+py+0Po5y02ouz3rz7D4biSBUAOw==";
export const ANIMATED: ReviewImage = {
  uri: "images/two-frame.gif",
  mediaType: "image/gif",
  width: 32,
  height: 16,
  bytes: GIF_TWO_FRAME,
};
/** Taller than wide, and wider than the reading column. */
export const TALL: ReviewImage = {
  uri: "images/tall.png",
  mediaType: "image/png",
  width: 1600,
  height: 2400,
  bytes: pngBase64(1600, 2400),
};
export const UPLOADED: ReviewImage[] = [CHART, PHOTO, TALL];

/** A read's `images` entry as the Review service sends it, for the server's pass-through. */
export const wireImage = (image: ReviewImage, n = 1) => ({ artifactId: `artifact:img${n}`, rev: `r${n}`, ...image });

export const EXTERNAL_URL = "https://pictures.example.test/team/board.png?size=large";
export const EXTERNAL_HOST = "pictures.example.test";

export const FIXTURES = {
  /** C1: an uploaded PNG and an uploaded JPEG, each a paragraph of its own. */
  c1: "![Weekly chart](images/chart.png)\n\n![Team photo](images/photo.jpg)\n\n![Tall poster](images/tall.png)\n",
  /** C2: an image in the line of text, with Markdown before and after it. */
  c2: "Sales rose in **March** ![Weekly chart](images/chart.png) and then held, see the [notes](https://notes.example.test).\n",
  /** C3: titles that align, in any letter case and with spaces around; other titles and no title do not. */
  c3:
    'Intro ![Weekly chart](images/chart.png " Center ") middle ![Team photo](images/photo.jpg "RIGHT") more ' +
    "![Tall poster](images/tall.png 'left') then ![Weekly chart](images/chart.png \"Figure 1\") and ![Team photo](images/photo.jpg) end.\n",
  /** C4: one uploaded image to press. */
  c4: "![Weekly chart](images/chart.png)\n",
  /** C5: an https image on another site. */
  c5: `The whiteboard: ![Board](${EXTERNAL_URL})\n`,
  /** C6: a relative path that was not uploaded, http:, data: and another scheme. */
  c6:
    "![Missing](images/missing.png) ![Plain http](http://pictures.example.test/a.png) " +
    "![Inline data](data:image/png;base64,AAAA) ![Ftp](ftp://files.example.test/a.png) ![](images/none.png)\n",
  /** C7: a paragraph of only images. */
  c7: "![Weekly chart](images/chart.png) ![Team photo](images/photo.jpg)\n![Missing](images/missing.png)\n",
  /** C9: an uploaded GIF between the other formats. */
  c9: "![Weekly chart](images/chart.png)\n\n![Team photo](images/photo.jpg)\n\n![Red and blue](images/two-frame.gif)\n",
  /** C8: a passage with text and an image, and one of only an image, beside plain passages. */
  c8: "Scope is fixed.\n\nSales rose in March ![Weekly chart](images/chart.png) and then held.\n\n![Weekly chart](images/chart.png)\n\nLaunch is Friday.\n",
};
