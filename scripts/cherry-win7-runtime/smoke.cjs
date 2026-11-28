const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

async function testOnnxRuntimeNode() {
  const ort = require(path.resolve('smoke/node_modules/onnxruntime-node'));
  const vadModel = path.resolve('.native-models/funasr-nano-int8/silero_vad.onnx');

  const dmlRejected = await ort.InferenceSession.create(vadModel, {
    executionProviders: ['dml']
  }).then(
    () => false,
    () => true
  );
  assert.equal(dmlRejected, true, 'DirectML provider must reject cleanly on Win7 stub');

  const started = performance.now();
  const session = await ort.InferenceSession.create(vadModel, {
    executionProviders: ['cpu']
  });
  const inputs = {};
  const chunk = new Float32Array(512);
  chunk[100] = 0.05;
  for (const name of session.inputNames) {
    if (name === 'input') {
      inputs[name] = new ort.Tensor('float32', chunk, [1, chunk.length]);
    } else if (name === 'sr') {
      inputs[name] = new ort.Tensor('int64', BigInt64Array.from([16000n]), [1]);
    } else if (name === 'state') {
      inputs[name] = new ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128]);
    } else if (name === 'h' || name === 'c') {
      inputs[name] = new ort.Tensor('float32', new Float32Array(2 * 1 * 64), [2, 1, 64]);
    } else {
      throw new Error(`Unexpected Silero VAD input name: ${name}`);
    }
  }
  const outputs = await session.run(inputs);
  const prob = outputs[session.outputNames[0]];
  assert(prob && prob.data && prob.data.length > 0, 'Silero VAD output missing');
  assert(Number.isFinite(prob.data[0]), 'Silero VAD output must be finite');
  return {
    ortInferenceMs: performance.now() - started,
    vadProb: Number(prob.data[0])
  };
}

async function testSherpaOnnxNode(runtimeConfig, host) {
  const sherpa = require(path.resolve('smoke/node_modules/sherpa-onnx-node'));
  assert.equal(sherpa.version, runtimeConfig.sherpaVersion);

  const ttsDir = path.resolve('.native-models/kokoro-multi-lang-v1.1');
  const ttsStarted = performance.now();
  const tts = await sherpa.OfflineTts.createAsync({
    model: {
      kokoro: {
        model: path.join(ttsDir, 'model.onnx'),
        voices: path.join(ttsDir, 'voices.bin'),
        tokens: path.join(ttsDir, 'tokens.txt'),
        dataDir: path.join(ttsDir, 'espeak-ng-data'),
        lexicon: ['lexicon-us-en.txt', 'lexicon-zh.txt'].map((file) => path.join(ttsDir, file)).join(',')
      },
      numThreads: 2,
      provider: 'cpu',
      debug: false
    },
    ruleFsts: ['date-zh.fst', 'number-zh.fst', 'phone-zh.fst'].map((file) => path.join(ttsDir, file)).join(','),
    maxNumSentences: 1
  });
  const audio = tts.generate({
    text: '你好，今天我们测试 Windows 7 和 English speech。',
    sid: 3,
    speed: 1,
    enableExternalBuffer: false
  });
  assert(audio.samples.length > audio.sampleRate);
  assert.equal(audio.sampleRate, 24000);
  assert(audio.samples.every(Number.isFinite));
  assert(
    audio.samples.some((sample) => Math.abs(sample) > 0.001),
    'Synthesized audio must not be silent'
  );
  sherpa.writeWave(path.resolve(`runtime-report/${host}-mixed.wav`), audio);
  const ttsMs = performance.now() - ttsStarted;

  const asrDir = path.resolve('.native-models/funasr-nano-int8');
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      funasrNano: {
        encoderAdaptor: path.join(asrDir, 'encoder_adaptor.int8.onnx'),
        llm: path.join(asrDir, 'llm.int8.onnx'),
        embedding: path.join(asrDir, 'embedding.int8.onnx'),
        tokenizer: path.join(asrDir, 'Qwen3-0.6B')
      },
      tokens: '',
      numThreads: 2,
      provider: 'cpu',
      debug: false
    }
  });
  const samples = new sherpa.LinearResampler(audio.sampleRate, 16000).flush(audio.samples);
  const stream = recognizer.createStream();
  stream.acceptWaveform({ sampleRate: 16000, samples });
  const asrStarted = performance.now();
  recognizer.decode(stream);
  const result = recognizer.getResult(stream);
  assert(result.text.trim().length > 0, 'ASR transcript must not be empty');
  return {
    sherpa: sherpa.version,
    durationSeconds: audio.samples.length / audio.sampleRate,
    ttsMs,
    asrMs: performance.now() - asrStarted,
    transcript: result.text
  };
}

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const runtimeConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'runtime.json'), 'utf8'));
  const host = process.type === 'utility' ? 'electron' : 'node';
  fs.mkdirSync(path.resolve('runtime-report'), { recursive: true });

  const ortResult = await testOnnxRuntimeNode();
  const sherpaResult = await testSherpaOnnxNode(runtimeConfig, host);
  const report = {
    host,
    arch: process.arch,
    versions: process.versions,
    ...ortResult,
    ...sherpaResult
  };
  fs.writeFileSync(path.resolve(`runtime-report/${host}-result.json`), JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify(report) + '\n');
  return report;
}

if (require.main === module) {
  main().then(
    () => process.exit(0),
    (error) => {
      process.stderr.write(error.stack + '\n');
      process.exit(1);
    }
  );
}

module.exports = { main };
