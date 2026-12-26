const express = require('express');
const transferService = require('../services/transferService');
const { HttpError } = require('../lib/errors');

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createTransferRouter(rootDir, maxUploadSize = 10737418240) {
  const router = express.Router();

  router.post('/upload', asyncRoute(async (req, res) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    const result = await transferService.uploadFile(rootDir, req.query.path, req, maxUploadSize);
    res.status(201).json(result);
  }));

  router.get('/download', asyncRoute(async (req, res, next) => {
    if (typeof req.query.path !== 'string') throw new HttpError(400, 'Параметр path обязателен.');
    await transferService.downloadFile(rootDir, req.query.path, req, res, next);
  }));

  router.post('/copy', asyncRoute(async (req, res) => {
    if (typeof req.body?.source !== 'string' || typeof req.body?.destination !== 'string') {
      throw new HttpError(400, 'Параметры source и destination обязательны.');
    }
    const result = await transferService.copyObject(rootDir, req.body.source, req.body.destination);
    res.status(201).json(result);
  }));

  router.post('/move', asyncRoute(async (req, res) => {
    if (typeof req.body?.source !== 'string' || typeof req.body?.destination !== 'string') {
      throw new HttpError(400, 'Параметры source и destination обязательны.');
    }
    const result = await transferService.moveObject(rootDir, req.body.source, req.body.destination);
    res.status(200).json(result);
  }));

  return router;
}

module.exports = { createTransferRouter };
