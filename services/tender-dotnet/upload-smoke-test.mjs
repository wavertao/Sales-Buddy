import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import JSZip from 'jszip';

const mib = 1024 * 1024;
const dll = resolve(process.argv[2] || 'services/tender-dotnet/bin/Release/net8.0/TenderDotnet.dll');
const sampleText = '投标人必须提交完整的项目设备资料、容量验收报告和试验记录供客户核对，并附原始依据。';

function multipart(fields, files) {
  const boundary = 'sales-buddy-upload-018-test';
  const start = '--' + boundary + '\r\n';
  const separator = Buffer.from('\r\n');
  const end = Buffer.from('--' + boundary + '--\r\n');
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(start + 'Content-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n'));
  }
  for (const { path, bytes } of files) {
    parts.push(Buffer.from(start + 'Content-Disposition: form-data; name="files"; filename="' + path + '"\r\n' +
      'Content-Type: application/octet-stream\r\n\r\n'), bytes, separator);
  }
  parts.push(end);
  return {
    method: 'POST',
    duplex: 'half',
    headers: {
      'content-type': 'multipart/form-data; boundary=' + boundary,
      'content-length': String(parts.reduce((total, part) => total + part.length, 0)),
    },
    body: (async function* () { yield* parts; })(),
  };
}

async function json(response, status) {
  const raw = await response.text();
  assert.equal(response.status, status, raw);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
  return JSON.parse(raw);
}

async function docx() {
  const zip = new JSZip();
  zip.file('word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
    sampleText + '</w:t></w:r></w:p></w:body></w:document>');
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('018 .NET tender upload contract', async (suite) => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((done) => socket.close(done));
  const base = 'http://127.0.0.1:' + port;
  const root = await mkdtemp(join(tmpdir(), 'tender-upload-018-'));
  let logs = '';
  const child = spawn(process.env.DOTNET || 'dotnet', [dll, '--urls', base], {
    cwd: root,
    env: { ...process.env, TMPDIR: root, TENDER_RULES_PATH: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  child.stdout.on('data', (data) => { logs += data; });
  child.stderr.on('data', (data) => { logs += data; });
  const bid = 'BID-TENDER-UPLOAD-018';
  const url = base + '/api/bids/' + bid + '/tender/upload';
  const send = (fields, files) => fetch(url, multipart(fields, files));
  const file = (path, text = sampleText) => ({ path, bytes: Buffer.from(text) });
  const error = async (response, status, pattern) => {
    const value = await json(response, status);
    assert.equal(typeof value.message, 'string');
    assert.match(value.message, pattern);
  };

  async function complete(files, name = '招标包') {
    const job = await json(await send({ name }, files), 200);
    assert.equal(job.bidId, bid);
    assert.equal(job.packageName, name);
    assert.ok(job.id);
    const endpoint = base + '/api/tender/jobs/' + encodeURIComponent(job.id);
    const expires = Date.now() + 20000;
    while (Date.now() < expires) {
      const current = await json(await fetch(endpoint), 200);
      assert.notEqual(current.status, 'failed', current.error);
      if (current.status === 'done') {
        assert.ok(current.runId);
        const result = await json(await fetch(base + '/api/tender/runs/' + encodeURIComponent(current.runId)), 200);
        assert.equal(result.id, current.runId);
        assert.equal(result.packageName, name);
        return result.files;
      }
      await delay(30);
    }
    assert.fail('解析任务未在测试时限内完成');
  }

  try {
    let ready = false;
    for (let i = 0; i < 100 && child.exitCode === null; i++) {
      ready = await fetch(base + '/health').then((response) => response.ok).catch(() => false);
      if (ready) break;
      await delay(40);
    }
    assert.ok(ready, logs);

    await suite.test('文件夹相对路径进解析结果，显示名只取最后一段', async () => {
      const path = 'RFP包/Appendix B/Form 1.docx';
      const result = await complete([{ path, bytes: await docx() }, file('RFP包/Readme.txt', '不同的说明')]);
      assert.deepEqual(result.map(({ path, name }) => [path, name]), [
        [path, 'Form 1.docx'], ['RFP包/Readme.txt', 'Readme.txt'],
      ]);
      assert.match(result[0].pages[0].text, /容量验收报告/);
    });

    await suite.test('UTF-8 中文与空格原样保留，系统文件和 ZIP 内临时项不落结果', async () => {
      const zip = new JSZip();
      zip.file('内层目录/扩展 说明.txt', '附录里的客户交付要求，供现场安装和验收使用。');
      zip.file('__MACOSX/垃圾.txt', '系统文件');
      zip.file('内层目录/.DS_Store', '系统文件');
      zip.file('内层目录/~$备份.docx', '临时文件');
      const result = await complete([
        file('招标包/中文 子目录/技术 要求.txt'),
        file('招标包/.DS_Store'), file('招标包/__MACOSX/隐藏.txt'),
        file('招标包/中文 子目录/~$临时.docx'),
        { path: '招标包/附件 包.zip', bytes: await zip.generateAsync({ type: 'nodebuffer' }) },
      ], '招标资料 中文');
      assert.deepEqual(result.map(({ path, name }) => [path, name]), [
        ['招标包/中文 子目录/技术 要求.txt', '技术 要求.txt'],
        ['招标包/附件 包.zip/内层目录/扩展 说明.txt', '扩展 说明.txt'],
      ]);
    });

    await suite.test('文件夹总大小超过 30 MiB 仍可上传和轮询', async () => {
      const result = await complete([
        file('大文件夹/要求.txt'),
        { path: '大文件夹/图纸/图纸 A.bin', bytes: Buffer.alloc(16 * mib, 65) },
        { path: '大文件夹/图纸/图纸 B.bin', bytes: Buffer.alloc(16 * mib, 66) },
      ]);
      assert.equal(result.length, 3);
      assert.ok(result.some(({ name }) => name === '要求.txt'));
    });

    await suite.test('61 个文件返回 4xx 及中文 message', async () => {
      const files = Array.from({ length: 61 }, (_, i) => file('包/' + (i + 1) + '.txt'));
      await error(await send({ name: '过多文件' }, files), 400, /60.*文件|文件.*60/);
    });

    await suite.test('危险路径被拒绝，反斜杠归一', async () => {
      for (const path of ['上层/../逃逸.txt', '/绝对路径.txt', 'C:\\系统\\绝对.txt', '\\服务器\\共享.txt']) {
        await error(await send({ name: '路径校验' }, [file(path)]), 400, /路径/);
      }
      const result = await complete([file('包\\子目录\\说明.txt')]);
      assert.equal(result[0].path, '包/子目录/说明.txt');
    });

    await suite.test('单个文件接受到 120 MiB，超限返回 413 中文 message', async () => {
      const bytes = Buffer.alloc(120 * mib + 1, 67);
      const result = await complete([{ path: '包/整整 120 MiB.bin', bytes: bytes.subarray(0, -1) }]);
      assert.equal(result[0].status, 'unsupported', result[0].notes?.join('；'));
      await error(await send({ name: '文件过大' }, [{ path: '包/大文件.bin', bytes }]), 413, /120/);
    });

    await suite.test('整包请求体超限时，服务器在读取正文之前返回 413 JSON', async () => {
      const reply = await new Promise((resolve, reject) => {
        const req = request(url, {
          method: 'POST',
          headers: { 'content-type': 'multipart/form-data; boundary=probe', 'content-length': 404 * mib + 1 },
        }, (res) => {
          const chunks = [];
          res.on('data', (data) => chunks.push(data));
          res.on('end', () => {
            resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
            req.destroy();
          });
          res.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(5000, () => req.destroy(new Error('等待请求体上限响应超时')));
        req.flushHeaders();
      });
      assert.equal(reply.status, 413, reply.body);
      assert.match(JSON.parse(reply.body).message, /400/);
    });
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
    await rm(root, { recursive: true, force: true });
  }
});
