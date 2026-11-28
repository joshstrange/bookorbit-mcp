// A stand-in for the PDF worker that allocates until the heap runs out, like a
// hostile PDF, so only the worker's resourceLimits can stop it.
const kept = [];
for (;;) kept.push(Array.from({ length: 100_000 }, (_, i) => ({ i })));
