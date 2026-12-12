import assert from 'node:assert/strict';
import test from 'node:test';
import { publicText } from '../apps/web/src/readable-page.ts';

test('readable CRM text keeps ordinary display data and removes control characters', () => {
  assert.equal(publicText('项目：储能 A\n金额：120 万元\u0000'), '项目：储能 A 金额：120 万元');
});

test('readable CRM text removes displayed credentials, contacts and private links', () => {
  const source = '负责人 test@example.test，电话 13812345678。链接 https://example.test/?token=unsafe' +
    ' 备注 Bearer unsafe-value; 示例 eyJhbGciOiJIUzI1NiJ9.eyJmb28iOiJiYXIifQ.signature';
  const sanitized = publicText(source);
  assert.match(sanitized, /负责人/);
  assert.match(sanitized, /已隐藏/);
  assert.match(sanitized, /\[链接\]/);
  assert.doesNotMatch(sanitized, /example\.test|13812345678|unsafe|eyJhbGci/);
});
