const express = require('express');
const { TextDecoder } = require('node:util');
const fsService = require('../services/fileService');
const { HttpError } = require('../lib/errors');

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createFilesRouter(rootDir) {
  const router = express.Router();

  router.get('/read', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const result = await fsService.readTextFile(rootDir, req.query.path);
    res.set('ETag', result.version).json(result);
  }));

  router.put('/write', express.raw({
    type: 'text/plain',
    limit: fsService.MAX_TEXT_FILE_BYTES
  }), asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const contentType = req.get('content-type') || '';
    const charset = contentType.match(/;\s*charset="?([^;"\s]+)/i)?.[1];
    if (!/^text\/plain(?:\s*;|$)/i.test(contentType) || charset && charset.toLowerCase() !== 'utf-8') {
      throw new HttpError(400, 'Содержимое должно быть в кодировке UTF-8.', 'UNSUPPORTED_ENCODING');
    }
    if (!Buffer.isBuffer(req.body)) {
      throw new HttpError(400, 'Ожидалось текстовое содержимое файла.');
    }

    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(req.body);
    } catch {
      throw new HttpError(400, 'Содержимое должно быть в кодировке UTF-8.', 'UNSUPPORTED_ENCODING');
    }
    const result = await fsService.writeTextFile(
      rootDir,
      req.query.path,
      content,
      req.get('if-match')
    );
    res.set('ETag', result.version).json(result);
  }));

  router.get('/preview', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const result = await fsService.readImagePreview(rootDir, req.query.path);
    res.set({
      'Cache-Control': 'no-store',
      'Content-Length': String(result.size),
      'Content-Type': result.mimeType,
      'X-Content-Type-Options': 'nosniff'
    }).send(result.data);
  }));

  router.get('/list', asyncRoute(async (req, res) => {
    const result = await fsService.listDirectory(rootDir, req.query.path ?? '/');
    res.json(result);
  }));

  router.get('/stat', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const result = await fsService.statObject(rootDir, req.query.path);
    res.json(result);
  }));

  router.post('/mkdir', asyncRoute(async (req, res) => {
    const result = await fsService.createDirectory(rootDir, req.body?.path);
    res.status(201).json(result);
  }));

  router.post('/create', asyncRoute(async (req, res) => {
    const result = await fsService.createFile(rootDir, req.body?.path);
    res.status(201).json(result);
  }));

  router.post('/rename', asyncRoute(async (req, res) => {
    const result = await fsService.renameObject(rootDir, req.body?.path, req.body?.newName);
    res.json(result);
  }));

  router.delete('/delete', asyncRoute(async (req, res) => {
    if (typeof req.body?.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    if (req.body.recursive !== undefined && typeof req.body.recursive !== 'boolean') {
      throw new HttpError(400, 'Параметр recursive должен быть boolean.');
    }
    const result = await fsService.deleteObject(rootDir, req.body.path, req.body.recursive === true);
    res.json(result);
  }));

  return router;
}

module.exports = { createFilesRouter };
