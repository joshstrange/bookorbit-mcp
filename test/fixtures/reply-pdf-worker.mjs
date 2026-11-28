// A stand-in for the PDF worker that posts whatever reply the test chose: the
// "PDF bytes" are that reply as JSON, so a test can send a malformed one.
import { parentPort, workerData } from "node:worker_threads";

parentPort.postMessage(JSON.parse(new TextDecoder().decode(workerData.data)));
