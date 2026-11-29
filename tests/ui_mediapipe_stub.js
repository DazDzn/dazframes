// Pretend MediaPipe: every face is the person encoded in the picture's colour; expression, blink and sharpness vary, so the quality gates really run.
let n = 0;
const rnd = () => { n = (n * 1103515245 + 12345) & 0x7fffffff; return n / 0x7fffffff; }; n = 42;
export const FilesetResolver = { forVisionTasks: async () => ({}) };
export const FaceLandmarker = { createFromOptions: async () => ({
  setOptions: async () => { },
  detect(src) {
    const pts = Array.from({ length: 478 }, (_, i) => { const a = i / 478 * 6.283, r = .12 + (i % 7) * .004; return { x: .5 + Math.cos(a) * r * .8, y: .5 + Math.sin(a) * r, z: 0 }; });
    const closed = rnd() < .3, smile = rnd();
    const set = (i, x, y) => { pts[i] = { x, y, z: 0 }; };
    // eyes: open ones are tall, closed ones are flat
    const h = closed ? .002 : .022;
    [[33, 160, 158, 133, 153, 144, .40], [362, 385, 387, 263, 373, 380, .60]].forEach(([o, u1, u2, i, l2, l1, cx]) => { set(o, cx - .045, .45); set(i, cx + .045 * (cx < .5 ? 1 : -1), .45); set(u1, cx - .015, .45 - h); set(u2, cx + .015, .45 - h); set(l1, cx - .015, .45 + h); set(l2, cx + .015, .45 + h); });
    const cat = (categoryName, score) => ({ categoryName, score });
    return { faceLandmarks: [pts], faceBlendshapes: [{ categories: [cat('mouthSmileLeft', smile), cat('mouthSmileRight', smile), cat('eyeBlinkLeft', closed ? .8 : .05), cat('eyeBlinkRight', closed ? .8 : .05), cat('jawOpen', rnd() * .4)] }],
      facialTransformationMatrixes: [{ data: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }] };
  },
}) };
export const ImageEmbedder = { createFromOptions: async () => ({
  embed(canvas) {      // identity = the dominant colour of the picture ('A' red, 'B' blue); plus noise
    const d = canvas.getContext('2d').getImageData(112, 112, 1, 1).data, who = d[0] > d[2] ? 0 : 1, v = new Float32Array(64);
    for (let i = 0; i < 64; i++) v[i] = (i % 2 === who ? 1 : 0) + (rnd() - .5) * .9;
    return { embeddings: [{ floatEmbedding: v }] };
  },
}) };
