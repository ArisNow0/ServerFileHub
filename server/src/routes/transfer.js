const express = require('express');
const transferService = require('../services/transferService');
const { HttpError } = require('../lib/errors');
const { createUploadSessions } = require('../services/uploadSessions');
const { virtualPath } = require('../lib/locations');

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createTransferRouter(locations, maxUploadSize = 10737418240) {
  const router = express.Router();
  const sessions = locations.entries.map(({ rootDir, name }) => ({
    rootDir, prefix: name ? '/' + name : '', service: createUploadSessions(rootDir, maxUploadSize)
  }));
  async function access(req, operation) {
    for (const { service, prefix } of sessions) {
      if (locations.virtual && !await service.contains(req.params.id)) continue;
      const result = await service.access(req, operation);
      if (result) result.path = virtualPath(prefix, result.path);
      return result;
    }
    throw new HttpError(404);
  }
  router.post('/upload/session', asyncRoute(async (req, res) => {
    const location = locations.resolve(req.body?.path);
    const { service } = sessions.find(entry => entry.rootDir === location.rootDir);
    const result = await service.create(req, location.prefix ? '/' + location.input : location.input);
    result.path = virtualPath(location.prefix, result.path);
    res.status(201).json(result);
  }));
  router.get('/upload/session/:id', asyncRoute(async (req, res) => {
    res.json(await access(req, 'status'));
  }));
  router.put('/upload/session/:id/chunk', asyncRoute(async (req, res) => {
    res.json(await access(req, 'chunk'));
  }));
  router.post('/upload/session/:id/complete', asyncRoute(async (req, res) => {
    res.json(await access(req, 'complete'));
  }));
  router.delete('/upload/session/:id', asyncRoute(async (req, res) => {
    await access(req, 'cancel');
    res.status(204).end();
  }));

  router.post('/upload', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    if (req.query.overwrite !== undefined && req.query.overwrite !== 'true') throw new HttpError(400);
    const location = locations.resolve(req.query.path);
    const result = await transferService.uploadFile(location.rootDir, location.input, req, maxUploadSize, req.query.overwrite === 'true');
    result.path = virtualPath(location.prefix, result.path);
    res.status(201).json(result);
  }));

  router.get('/download', asyncRoute(async (req, res, next) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const location = locations.resolve(req.query.path);
    await transferService.downloadFile(location.rootDir, location.input, req, res, next);
  }));

  async function transfer(req, res, operation, status) {
    if (typeof req.body?.source !== 'string' || typeof req.body?.destination !== 'string') {
      throw new HttpError(400, 'Параметры source и destination обязательны.');
    }
    const source = locations.resolve(req.body.source);
    const destination = locations.resolve(req.body.destination);
    const result = await operation(source.rootDir, source.input, destination.input, destination.rootDir);
    res.status(status).json({
      source: virtualPath(source.prefix, result.source),
      destination: virtualPath(destination.prefix, result.destination)
    });
  }
  router.post('/copy', asyncRoute((req, res) => transfer(req, res, transferService.copyObject, 201)));
  router.post('/move', asyncRoute((req, res) => transfer(req, res, transferService.moveObject, 200)));

  return router;
}

module.exports = { createTransferRouter };
