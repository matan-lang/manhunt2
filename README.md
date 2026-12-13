# Manhunt

Real-world hide and chase. Hunters get a fuzzy, shrinking circle of each runner's area at random intervals.

## Modes
- **Classic**: two teams. One runs, one hunts. Tagged runners are out. After the round, the teams swap.
- **Infection**: a few hunters start. Each tagged runner becomes a hunter. The game ends when there are no survivors (or when time runs out, if you set a time limit).

## Rules the host can set
Round length, head start, ping range (random time between X and Y minutes), first circle size,
shrink % per ping, smallest circle, ping warning for runners, "hunter nearby" alert distance, play-area circle.

## Try it without Firebase
While `firebase-config.js` still says PASTE, the app runs in **demo mode**. Open it in several tabs of one
browser; each tab is a player. Tap the map to move.

## Go live
1. Paste your Firebase web config into `firebase-config.js`.
2. In the Firebase console go to Realtime Database → Rules and paste `database.rules.json`.
   (Test mode stops working after 30 days, and these rules don't expire.)
3. Host the folder on any HTTPS site. GPS needs HTTPS. With Firebase Hosting, from a computer with Node.js:
   ```
   npx firebase-tools login
   npx firebase-tools deploy
   ```
   Your game is then at `https://manhunt-f7314.web.app`.
4. On each phone, open the link, then choose **Add to Home Screen** (iPhone: Share button; Android: ⋮ menu).

## Playing tips
- Keep the app open with the screen on. GPS only updates while it's in front, and the app asks the phone to stay awake.
- Allow location access when asked.
- If someone's phone dies, the host can mark them caught from the Players sheet.
