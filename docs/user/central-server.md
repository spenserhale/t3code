# Central server

A central server is one of your environments that keeps shared defaults and preferences for all of them. The other environments follow it: each copies its data over a [linked environment](./remote-access.md#link-another-environment) link and keeps using that copy while the central server is away.

## Set it up

1. In **Settings → Environments → Central server**, click **Make central** on the machine that should hold the data.
2. Link each other machine to it: **Link to …** on that machine's row opens the link dialog. Any access level works, read-only included.
3. Click **Follow …** on each other machine.

The **Central server** section appears once a connected environment can take part. An environment running a build without central server support shows **Cannot use a central server**. A machine whose [managed policy](./managed-policy.md) turns linked environments off cannot follow or serve as the central server.

## What follows the central server

- **Custom model prices and mappings** (**Usage → Model prices**). Saving to **All environments** makes the price the central server's default. The central server and connected machines that follow it take the default in place of their own price or mapping for that model; other connected environments get your changes as their own. A machine that was offline picks up the default at its next sync, unless it has its own price for that model. Saving to chosen environments sets their own price, which wins over the central server's.
- **Usage page preferences**: the open view (Cost, Tokens or Limits), the period, and hidden providers. Until someone changes one while the central server is connected, each device keeps its own.

A value a machine stores that equals the central server's is dropped from its settings, so the machine follows the central server for it from then on. A machine can set its own price or mapping for one of the central server's models, but cannot remove the central server's.

## When machines sync

A machine that follows the central server copies its data when it starts, once a day, and when you click **Sync now**. Each row shows when that machine last synced, and the error if its last sync failed.

When you save model prices for **All environments**, the other machines the app is connected to sync right away; the rest catch up at their next start or daily sync.

## While the central server is away

- Following machines keep using the copy they last synced.
- **All environments** in **Usage → Model prices** asks you to connect to the central server. Prices for chosen environments can still be changed.
- Usage page preference changes are not sent to the central server later. The next time you open the Usage page with the central server, or a machine that follows it, connected, it shows the central server's preferences again.

## Change or stop it

- **Stop following** makes a machine use only its own settings. Values it had that matched the central server's were dropped when it followed, so they are gone too.
- **Stop being central** keeps the data on that machine, and **Make central** there brings it back. Until then, following machines fail to sync, and that machine also stops using the central server's prices and mappings, including ones it had before they were saved there.
- To move it, click **Stop being central** on the old central server first: **Make central** shows only while the app sees no central server. Making another machine central does not move the data. To keep it, copy the `central` folder from `<t3-home>/userdata` on the old central server to the new one before clicking **Make central**, then click **Follow** on the other machines again.
