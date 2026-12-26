const CF_HDROP = 15;

// Read only the Windows file list. Never interpret clipboard text as a path.
function createWindowsClipboard(limit, koffi = require('koffi')) {
  const user = koffi.load('user32.dll');
  const shell = koffi.load('shell32.dll');
  const available = user.func('bool __stdcall IsClipboardFormatAvailable(uint format)');
  const sequence = user.func('uint __stdcall GetClipboardSequenceNumber()');
  const open = user.func('bool __stdcall OpenClipboard(void *window)');
  const close = user.func('bool __stdcall CloseClipboard()');
  const getData = user.func('void * __stdcall GetClipboardData(uint format)');
  const query = shell.func('uint __stdcall DragQueryFileW(void *drop, uint index, void *buffer, uint length)');

  function readFiles() {
    if (!open(null)) throw new Error('Clipboard busy');
    try {
      const drop = getData(CF_HDROP);
      if (!drop) throw new Error('No file list');
      const count = query(drop, 0xffffffff, null, 0);
      if (!count || count > limit) throw new Error('Invalid file count');
      const files = [];
      for (let index = 0; index < count; index++) {
        const length = query(drop, index, null, 0);
        if (!length || length > 32767) throw new Error('Invalid file name');
        const buffer = Buffer.alloc((length + 1) * 2);
        if (query(drop, index, buffer, length + 1) !== length) throw new Error('Incomplete file name');
        files.push(buffer.toString('utf16le', 0, length * 2));
      }
      return files;
    } finally {
      close();
    }
  }

  return { sequence, hasFiles: () => available(CF_HDROP), readFiles };
}

module.exports = { createWindowsClipboard };
