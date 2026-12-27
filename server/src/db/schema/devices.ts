import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { channels } from "./channels";
import { sql } from "drizzle-orm";

export const devices = sqliteTable("devices", {
  id: integer("devices.id", { mode: "number" })
    .primaryKey({
      autoIncrement: true,
    })
    .notNull(),
  // The unique id the outstation reports. Learnt the first time it is heard from, and used from then on to follow it if its IP address changes
  uid: text("devices.uid"),
  ip: text("devices.ip").notNull(),
  port: integer("devices.port").notNull(),
  name: text("devices.name"),
  location: text("devices.location"),
  hidden: integer("devices.hidden", { mode: "boolean" })
    .default(false)
    .notNull(),
  channel: integer("channels.id", { mode: "number" })
    .default(sql`NULL`)
    .references(() => channels.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
});
