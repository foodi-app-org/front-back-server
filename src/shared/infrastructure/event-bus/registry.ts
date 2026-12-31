// src/shared/infrastructure/eventBus/registry.ts
import fs from 'node:fs'
import path from 'node:path'

import { PubSub } from 'graphql-subscriptions'

import type { DomainSubscriber } from '../../domain/EventBus'
import { eventBus } from './RxjsEventBus'

/**
 * Dynamically loads all subscribers following pattern:
 */
export const registerSubscribersFromModules = (baseDir: string, pubsub: PubSub): void => {
  const modulesDir = path.join(baseDir, __filename.endsWith('.ts') ? 'src' : 'build', 'modules')

  if (!fs.existsSync(modulesDir)) return

  const modules = fs.readdirSync(modulesDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)

  modules.forEach(m => {
    const subDir = path.join(modulesDir, m, 'infrastructure', 'subscribers')

    if (!fs.existsSync(subDir)) return

    const files = fs.readdirSync(subDir).filter(f => /Subscriber\.(ts|js)$/.test(f))

    files.forEach(file => {
      const full = path.join(subDir, file)
      // Compiled subscribers are included by pkg's build/**/*.js script glob.
      const mod = (require as (id: string, pkgHint: string) => unknown)(full, 'must-exclude') as Record<string, unknown>

      Object.values(mod).forEach((exp) => {
        const executedSub = (typeof exp === 'function') ? exp(pubsub) : exp as Partial<DomainSubscriber>

        if (executedSub?.eventName && executedSub?.handler) {
          eventBus.subscribe(executedSub as DomainSubscriber)
          console.info(`[EventBus] registered subscriber ${executedSub.eventName} from ${file}`)
        }
      })
    })
  })
}
