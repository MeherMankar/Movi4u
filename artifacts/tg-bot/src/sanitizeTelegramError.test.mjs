import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeTelegramErrorMessage } from './sanitizeTelegramError.mjs';

test('redacts configured bot tokens in error messages and API URLs', () => {
  const token = '123456789:dummy_test_token';
  const error = new Error(`Request failed at https://api.telegram.org/bot${token}/getUpdates (${token})`);

  assert.equal(
    sanitizeTelegramErrorMessage(error, token),
    'Request failed at https://api.telegram.org/bot[REDACTED]/getUpdates ([REDACTED])',
  );
});

test('redacts token-bearing Telegram API URL paths without a configured token', () => {
  const error = new Error('Request failed at https://api.telegram.org/bot123456789:dummy_test_token/getUpdates');

  assert.equal(
    sanitizeTelegramErrorMessage(error),
    'Request failed at https://api.telegram.org/bot[REDACTED]/getUpdates',
  );
});
