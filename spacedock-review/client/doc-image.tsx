import { Icon, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import type { ReviewImage } from "../shared/review";
import { dataUri, type DocPart, type ImageAlign, imageLabel, imageRows, resolveImage, splitImages } from "./images";
import { Button, type Look, SPACE } from "./ui";

// Draws a text block that holds images: its text runs through Paseo's Markdown and its images between
// them, in the order written. What each image shows follows Review Web's format list (see images.ts).

/** An image on screen, as the enlarged view needs it. */
export interface ShownImage {
  uri: string;
  alt: string;
  /** Width over height. */
  ratio: number;
}

type ImagePart = Extract<DocPart, { kind: "image" }>;

const ALIGN: Record<ImageAlign, "flex-start" | "center" | "flex-end"> = {
  left: "flex-start",
  center: "center",
  right: "flex-end",
};

/** The box that stands for an image that is not drawn; with `onPress`, pressing it loads the image. */
function ImageBox({ look, label, hint, onPress }: { look: Look; label: string; hint?: string; onPress?(): void }) {
  const c = look.theme.colors;
  const box = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACE.sm,
        maxWidth: "100%",
        borderWidth: 1,
        borderStyle: "dashed",
        borderColor: c.border,
        borderRadius: 8,
        backgroundColor: c.surface1,
        paddingHorizontal: 12,
        paddingVertical: 8,
      }}
    >
      <Icon name="Image" size={14} color={c.foregroundMuted} />
      <Text numberOfLines={2} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12.5 }}>
        {label}
      </Text>
    </View>
  );
  if (!onPress) return box;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={hint ?? label} onPress={onPress} style={{ maxWidth: "100%" }}>
      {box}
    </Pressable>
  );
}

/** A drawn image: at its own size, never wider than the column, and enlarged when pressed. */
function Picture({
  shown,
  width,
  onZoom,
  onError,
}: {
  shown: ShownImage;
  width?: number;
  onZoom(image: ShownImage): void;
  onError?(): void;
}) {
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={shown.alt ? `Enlarge image: ${shown.alt}` : "Enlarge image"}
      onPress={() => onZoom(shown)}
      style={{ width: "100%", maxWidth: width, aspectRatio: shown.ratio }}
    >
      <Image
        source={{ uri: shown.uri }}
        accessibilityLabel={shown.alt}
        resizeMode="contain"
        onError={onError}
        style={{ width: "100%", height: "100%" }}
      />
    </Pressable>
  );
}

/** An https image on another site: a box with its host until it is pressed, then the image. */
export function ExternalImage({
  look,
  url,
  host,
  alt,
  onZoom,
}: {
  look: Look;
  url: string;
  host: string;
  alt: string;
  onZoom(image: ShownImage): void;
}) {
  // The state belongs to one address. React keeps it by place, so when another review or version puts
  // a different address here, the state of the old one is ignored and the new one waits for its press.
  type Step = { step: "box" | "loading" | "failed" } | { step: "shown"; width: number; height: number };
  const [kept, setKept] = useState<{ url: string } & Step>({ url, step: "box" });
  const state: Step = kept.url === url ? kept : { step: "box" };
  if (state.step === "shown") {
    return <Picture shown={{ uri: url, alt, ratio: state.width / state.height }} width={state.width} onZoom={onZoom} />;
  }
  // A late answer about an address no longer here changes nothing.
  const setState = (next: Step) => setKept((now) => (now.url === url || next.step === "loading" ? { url, ...next } : now));
  const load = () => {
    setState({ step: "loading" });
    Image.getSize(
      url,
      (width, height) => setState(width > 0 && height > 0 ? { step: "shown", width, height } : { step: "failed" }),
      () => setState({ step: "failed" }),
    );
  };
  if (state.step === "loading") return <ImageBox look={look} label={`Loading · ${host}`} />;
  return (
    <ImageBox
      look={look}
      label={state.step === "failed" ? `Could not load · ${host}` : host}
      hint={`Load image from ${host}`}
      onPress={load}
    />
  );
}

/** An uploaded image. The service checks a file's structure, not that it decodes, so one that fails to draw becomes its labelled box. */
function UploadedImage({ look, image, alt, onZoom }: { look: Look; image: ReviewImage; alt: string; onZoom(image: ShownImage): void }) {
  const uri = dataUri(image);
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === uri) return <ImageBox look={look} label={imageLabel(alt)} />;
  return (
    <Picture
      shown={{ uri, alt, ratio: image.width / image.height }}
      width={image.width}
      onZoom={onZoom}
      onError={() => setFailed(uri)}
    />
  );
}

/** One written image, shown by where it comes from. */
export function DocImage({
  look,
  part,
  images,
  onZoom,
}: {
  look: Look;
  part: ImagePart;
  images: readonly ReviewImage[];
  onZoom(image: ShownImage): void;
}) {
  const from = resolveImage(part.src, images);
  if (from.kind === "uploaded") {
    return <UploadedImage look={look} image={from.image} alt={part.alt} onZoom={onZoom} />;
  }
  if (from.kind === "external") return <ExternalImage look={look} url={from.url} host={from.host} alt={part.alt} onZoom={onZoom} />;
  return <ImageBox look={look} label={imageLabel(part.alt)} />;
}

/** A text block with images in it. `source` is the block's Markdown, as for any block. */
export function ImageBlock({
  look,
  source,
  images,
  onZoom,
}: {
  look: Look;
  source: string;
  images: readonly ReviewImage[];
  onZoom(image: ShownImage): void;
}) {
  return (
    <View style={{ gap: SPACE.sm }}>
      {imageRows(splitImages(source)).map((row, i) =>
        row.kind === "text" ? (
          <Markdown key={i}>{row.source}</Markdown>
        ) : row.kind === "aligned" ? (
          <View key={i} style={{ alignItems: ALIGN[row.align] }}>
            <DocImage look={look} part={row.image} images={images} onZoom={onZoom} />
          </View>
        ) : (
          <View key={i} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: SPACE.sm }}>
            {row.images.map((part, k) => (
              <DocImage key={k} look={look} part={part} images={images} onZoom={onZoom} />
            ))}
          </View>
        ),
      )}
    </View>
  );
}

/** The enlarged image: the whole panel, the image at full width, closed by the button or a press on it. */
export function ImageZoom({ look, image, onClose }: { look: Look; image: ShownImage; onClose(): void }) {
  const c = look.theme.colors;
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <View
      accessibilityViewIsModal
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: c.surface0 }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.md,
          padding: SPACE.md,
          borderBottomWidth: 1,
          borderBottomColor: c.border,
        }}
      >
        <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 12.5 }}>
          {image.alt || "Image"}
        </Text>
        <Button look={look} label="Close" icon="X" onPress={onClose} />
      </View>
      <ScrollView style={{ flex: 1 }}>
        <Pressable accessibilityRole="imagebutton" accessibilityLabel="Close the enlarged image" onPress={onClose}>
          {failed === image.uri ? (
            <ImageBox look={look} label={imageLabel(image.alt)} />
          ) : (
            <Image
              source={{ uri: image.uri }}
              accessibilityLabel={image.alt}
              resizeMode="contain"
              onError={() => setFailed(image.uri)}
              style={{ width: "100%", aspectRatio: image.ratio }}
            />
          )}
        </Pressable>
      </ScrollView>
    </View>
  );
}
