import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

const connectionString = process.env.DATABASE_URL

if (!connectionString) {
  console.warn(
    '[db] DATABASE_URL non impostata: il DB non è ancora collegato. ' +
      'Su Railway basta allegare un servizio Postgres al progetto, la variabile arriva da sola.',
  )
}

export const client = connectionString ? postgres(connectionString) : null
export const db = client ? drizzle(client, { schema }) : null
