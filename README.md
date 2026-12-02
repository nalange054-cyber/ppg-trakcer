# PPG Tracker (Supabase + Vercel)

## 1. Supabase
1. Create a project at supabase.com.
2. SQL Editor > New query > paste all of `supabase.sql` > Run.
3. Project Settings > API: copy the Project URL and the `service_role` key.
   The service_role key is secret. It lives only in server environment variables, never in public/.

## 2. Run locally
    npm install
    SUPABASE_URL=https://xxxx.supabase.co SUPABASE_KEY=your-service-role-key node server.js

## 3. Deploy on Vercel
1. Push this folder to GitHub, then Import it in Vercel.
2. Settings > Environment Variables: add SUPABASE_URL and SUPABASE_KEY.
3. Deploy. `vercel.json` routes everything through server.js.

## How it works
- Create a team with a mod PIN (4-8 digits) and get a 6-letter team code.
- Teammates open the team link and watch scores update every 5 seconds.
- Entering the PIN makes you a mod who can edit. PINs are hashed; 5 wrong tries locks a team for 15 minutes.
