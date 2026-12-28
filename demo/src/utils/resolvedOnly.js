/**
 * Options of a `pass()` that keeps the picture and not the four samples a pixel it was made of. Once
 * they are resolved nothing reads the samples again, but three writes them out to memory every frame
 * unless told not to: 160 MB of colour and depth at 2880 by 1800. An effect that reads the depth of
 * the pass needs `storeMultisampledDepthBuffer: true`.
 */
export const RESOLVED_ONLY = { storeMultisampledColorBuffer: false, storeMultisampledDepthBuffer: false }
