import express from 'express'
import { handleFayanBackup } from '../controllers/fayanController.js'

const router = express.Router()

const routes = [{ path: '/backup', methods: ['get', 'post'], handler: handleFayanBackup }]

routes.forEach(({ path, methods, handler }) => {
  methods.forEach((method) => {
    router[method](path, handler)
  })
})

export default router
