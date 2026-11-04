# Demonstration deployment on Render

This is the same demonstration instance as `docs/deploy-railway.md`: simulated data and one named CEO account, with no external effects. It is defined in `render.yaml`, so Render creates everything in one go.

**Cost:** web $7, worker $7 and Postgres (basic-256mb) about $6, so roughly **$20 a month**. Render's free tier can't run the background worker.

## Steps
1. Sign up at **render.com**, signing in with GitHub, and add a card under **Billing**.
2. Click **New → Blueprint**. Connect GitHub if asked, and allow access to **cgallagherp/Omni-OS**.
3. Choose **cgallagherp/Omni-OS** and, under branch, choose **`omni-os-v2`**.
4. Render reads `render.yaml` and lists three things to create: `omni-os-web`, `omni-os-runtime` and `omni-os-db`. It asks for three values:
   - `OS_DEMO_CEO_EMAIL`: the CEO's email address;
   - `OS_DEMO_CEO_NAME`: the CEO's full name;
   - `OS_DEMO_CEO_PASSWORD`: a temporary password of 12+ characters.

   The other secrets are generated automatically.
5. Click **Apply** (or **Deploy Blueprint**). The first build takes about 5–10 minutes.
6. Open **omni-os-web → Events/Logs**. The pre-deploy step should show `loaded the simulated Infoshare+ dataset`, `disabled 6 demonstration accounts` and `CEO account ready`.
7. The address is at the top of the **omni-os-web** page (`https://omni-os-web-xxxx.onrender.com`). Open it and sign in as the CEO, then sign out.
8. In **omni-os-web → Environment**, delete `OS_DEMO_CEO_PASSWORD` and save.
9. Send the CEO the address and `docs/demo-welcome.md`. Send the password separately.

## If something fails
- **`cannot create database role`:** the database user can't create the app's least-privilege roles. Copy the log line and get help; the roles can be created once by hand.
- **The worker restarts a few times at first:** this is normal. It starts before the web app has set up the database.

## Turning it off
Delete the three resources, or the Blueprint, in Render. This deletes the database and the CEO's account.
