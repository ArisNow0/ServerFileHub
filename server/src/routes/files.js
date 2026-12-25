const express = require('express');
const fsService = require('../services/fileService');
const { HttpError } = require('../lib/errors');

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createFilesRouter(rootDir) {
  const router = express.Router();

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
