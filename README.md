# Manga List

A personal manga and manhwa tracker for iPhone and Mac. Search a title, add it, and keep it in Reading, Read, Plan to Read or Dropped, with chapter progress, score, notes and dates.

It is a plain web app with no build step. Search asks [AniList](https://anilist.co), [MangaBaka](https://mangabaka.org) and [Kitsu](https://kitsu.app) together and merges the same series into one result.

The list is saved on the device first, so it always works offline. Once the online copy is set up, changes upload whenever there is internet, and every signed-in device gets them.

## Set up the online copy (once)

Uses Firebase's free Spark plan, which needs no payment card.

1. In the [Firebase console](https://console.firebase.google.com), create a project. Google Analytics is not needed.
2. Go to **Databases & Storage > Firestore** and choose **Create database**. Pick the Standard edition if asked, keep the database ID as `(default)`, choose a location near you (Tokyo is `asia-northeast1`), and start in **production mode**.
3. Open the database's **Rules** tab, replace everything with the contents of `firestore.rules`, and publish.
4. Go to **Security > Authentication > Sign-in method** and enable **Email/Password**.
5. In the **Users** tab, add yourself with an email and password. This is the sign-in for the app.
6. In Authentication's **Settings > User actions**, turn off sign-up so nobody else can make an account.
7. In **Project settings > General > Your apps**, add a **Web app**. Copy `apiKey` and `projectId` into `firebase-config.js`.

Both values are meant to be public. The rules and your password protect the list. GitHub may still send an alert about the key.

## Put it online (once)

1. Create a new **public** GitHub repository, for example `manga-list`.
2. Upload everything in this folder, including `icons`, so `index.html` is at the top level.
3. Open **Settings > Pages**, choose **Deploy from a branch**, then `main` and `/ (root)`, and save.
4. After a minute or two the app is at `https://YOUR-USERNAME.github.io/manga-list/`.

The repository holds only the app. Your reading list is never in it.

## Add it to the iPhone

1. Open that address in **Safari**.
2. Tap **Share**, then **Add to Home Screen**.
3. Open it from the new icon and always use it from there. Safari and the Home Screen app keep separate lists.

4. In **More**, sign in under **Online copy**.

## Use it on the Mac

Open the same address in Safari, Chrome or another current browser and sign in under **More**. In Safari, **File > Add to Dock** makes it a separate app.

## How syncing works

- It syncs on open, shortly after each change, when internet returns, and about once a minute while open.
- If the same title was changed on two devices, the newer change to that title is kept.
- The iPhone cannot sync while the app is closed. Offline changes upload the next time it is open with internet.

## Try it on a computer

    python3 -m http.server 8000

Then open http://localhost:8000.

## New chapters

Once a day, when the app is opened, it looks up the newest chapter of everything in Reading from [MangaBaka](https://mangabaka.org). A title moves to **Ready** at 100 new chapters (change this in More), or when the series ends with chapters left to read.

## Files

- `core.js`: list rules, storage, AniList requests, import parsing
- `app.js`: screens and buttons
- `sources.js`: searching several sites and merging duplicates
- `latest.js`: newest chapter lookups
- `sync.js`: sign-in and syncing
- `firebase-config.js`: your Firebase project values
- `firestore.rules`: who can read the database
- `style.css`: appearance, light and dark
- `sw.js`: offline support. If you rename or add files, update the list at the top.
