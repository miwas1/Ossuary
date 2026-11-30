// What `sharp` resolves to in a Cloudflare Workers build (D-173): sharp is a native module and can't load there.
// gateway/media.ts never calls it on a Worker (the Images binding resizes instead), so this only has to exist.
export default function sharp(): never {
  throw new Error("sharp is not available on Cloudflare Workers; images are resized with the Images binding");
}
