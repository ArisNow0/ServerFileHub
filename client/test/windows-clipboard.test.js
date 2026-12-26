const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWindowsClipboard } = require('../src/main/windowsClipboard');

test('Windows file lists use Unicode paths, reject invalid counts and always release the clipboard', () => {
  const files = ['C:\\Test\\файл.png', 'D:\\Work\\archive.zip'];
  let closed = 0;
  const functions = {
    OpenClipboard: () => true,
    CloseClipboard: () => { closed++; },
    IsClipboardFormatAvailable: format => format === 15,
    GetClipboardSequenceNumber: () => 123,
    GetClipboardData: format => format === 15 ? 1 : null,
    DragQueryFileW: (_, index, output) => {
      if (index === 0xffffffff) return files.length;
      if (output) output.write(files[index], 'utf16le');
      return files[index].length;
    }
  };
  const koffi = {
    load: () => ({ func: signature => functions[signature.match(/__stdcall (\w+)/)[1]] })
  };
  const clipboard = createWindowsClipboard(2, koffi);
  assert.equal(clipboard.hasFiles(), true);
  assert.equal(clipboard.sequence(), 123);
  assert.deepEqual(clipboard.readFiles(), files);
  files.push('C:\\Test\\third.txt');
  assert.throws(() => clipboard.readFiles(), /count/);
  assert.equal(closed, 2);
});
