const express = require('express');
const { TextDecoder } = require('node:util');
const fsService = require('../services/fileService');
const { HttpError } = require('../lib/errors');
const { createSearch } = require('../services/searchService');
const { virtualPath } = require('../lib/locations');

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createFilesRouter(locations) {
  const router = express.Router();
  const search = createSearch(locations);
  async function operate(input, operation, ...args) {
    const location = locations.resolve(input);
    const result = await operation(location.rootDir, location.input, ...args);
    if (result.path) result.path = virtualPath(location.prefix, result.path);
    return result;
  }
  router.get('/search', asyncRoute(search.page));
  router.delete('/search/:id', asyncRoute(async (req, res) => {
    await search.cancel(req);
    res.status(204).end();
  }));

  router.get('/read', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const result = await operate(req.query.path, fsService.readTextFile);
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
    const result = await operate(
      req.query.path, fsService.writeTextFile,
      content,
      req.get('if-match')
    );
    res.set('ETag', result.version).json(result);
  }));

  router.get('/preview', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const result = await operate(req.query.path, fsService.readImagePreview);
    res.set({
      'Cache-Control': 'no-store',
      'Content-Length': String(result.size),
      'Content-Type': result.mimeType,
      'X-Content-Type-Options': 'nosniff'
    }).send(result.data);
  }));

  router.get('/list', asyncRoute(async (req, res) => {
    const input = req.query.path ?? '/';
    if (locations.virtual && input === '/') {
      return res.json({ path: '/', items: locations.entries.map(({ name }) => ({
        name, type: 'directory', size: null, modifiedAt: null, extension: null
      })) });
    }
    const result = await operate(input, fsService.listDirectory);
    res.json(result);
  }));

  router.get('/stat', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    if (locations.virtual && req.query.path === '/') {
      return res.json({ name: 'Locations', type: 'directory', size: null, modifiedAt: null, extension: null });
    }
    const location = locations.resolve(req.query.path);
    const result = await fsService.statObject(location.rootDir, location.input);
    if (location.prefix && location.input === '.') result.name = location.prefix.slice(1);
    res.json(result);
  }));

  router.post('/mkdir', asyncRoute(async (req, res) => {
    const result = await operate(req.body?.path, fsService.createDirectory);
    res.status(201).json(result);
  }));

  router.post('/create', asyncRoute(async (req, res) => {
    const result = await operate(req.body?.path, fsService.createFile);
    res.status(201).json(result);
  }));

  router.post('/rename', asyncRoute(async (req, res) => {
    const result = await operate(req.body?.path, fsService.renameObject, req.body?.newName);
    res.json(result);
  }));

  router.delete('/delete', asyncRoute(async (req, res) => {
    if (typeof req.body?.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    if (req.body.recursive !== undefined && typeof req.body.recursive !== 'boolean') {
      throw new HttpError(400, 'Параметр recursive должен быть boolean.');
    }
    const result = await operate(req.body.path, fsService.deleteObject, req.body.recursive === true);
    res.json(result);
  }));

  return router;
}

module.exports = { createFilesRouter };
