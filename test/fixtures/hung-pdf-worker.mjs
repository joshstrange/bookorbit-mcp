// A stand-in for the PDF worker that never finishes: it spins the CPU
// forever, like a pathological PDF, so only Worker.terminate() can stop it.
for (;;) Math.random();
