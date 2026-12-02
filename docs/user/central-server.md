# Central server

A central server is one of your environments that keeps shared defaults and preferences for all of them. The other environments follow it: each copies its data over a [linked environment](./remote-access.md#link-another-environment) link and keeps using that copy while the central server is away.

## Set it up

1. Turn on **Settings → Labs → Linked environments** on every machine, the central server included.
2. In **Settings → Environments → Central server**, click **Make central** on the machine that should hold the data.
3. Link each other machine to it: **Link to …** on that machine's row opens the link dialog. Any access level works, read-only included.
4. Click **Follow …** on each other machine.

The **Central server** section appears once a connected environment can take part. An environment running a build without central server support shows **Cannot use a central server**.

## When machines sync

A machine that follows the central server copies its data when it starts, once a day, and when you click **Sync now**. Each row shows when that machine last synced, and the error if its last sync failed.

## While the central server is away

- Following machines keep using the copy they last synced.

## Change or stop it

- **Stop following** makes a machine use only its own settings.
- **Stop being central** keeps the data on that machine, and **Make central** there brings it back. Until then, following machines fail to sync.
- To move it, click **Stop being central** on the old central server first: **Make central** shows only while the app sees no central server. Making another machine central does not move the data. To keep it, copy the `central` folder from `<t3-home>/userdata` on the old central server to the new one before clicking **Make central**, then click **Follow** on the other machines again.
