# What you can do in VERA today

VERA has two halves. **Research** is where you collect sources and log the good
bits: clips, quotes, pictures and sound. **Authoring** is where you turn them
into a script. This page lists what each one does right now, grouped by the job
you are doing.

Checked on 23 December 2026.

| Part | Version checked |
| --- | --- |
| Research, the Chrome extension and the desktop app | `567923c0` |
| Authoring | `e75f00ab` |

**How to read the State column**

| State | What it means |
| --- | --- |
| **Works** | I did it myself in the running app, with made-up projects. |
| **Works, by test** | I could not try it by hand. An automated check of this version does it and passes. |
| **Seen in code only** | It is built, but I could only read it. Treat it as unproven. |
| **Partly** | Some of it works. The row says what is missing. |
| **Not yet** | The button is there but switched off, or the feature is planned. |

★ marks the handy things that are easy to forget.

**Who can do what.** Each person has one role in each project. "Anyone who can
edit" on this page means Researchers, Editors and Producers in Research.
Viewers can look at everything but not change it.

---

## Handy features that are easy to forget

### In Research

- ★ **Select words and press C.** In a video's transcript, select a passage and
  press `C`. The clip is logged, with its exact start and end.
- ★ **Mark a clip without a transcript.** Press **In** and **Out** while you
  watch. Good for pictures with no speech.
- ★ **Search inside what was said.** `Ctrl+F` (or `⌘F`) on a video jumps to
  **Search transcript** instead of the browser's own search.
- ★ **Copy with citation.** One button copies the words, the times, the source
  and a YouTube link that starts at that moment.
- ★ **Why this?** Leave a one-line note on a source saying why it is worth
  opening. Everyone sees it beside the title.
- ★ **Moments.** From Chrome, save a point in a YouTube video to come back to.
  In Research, **Start clip here** turns it into a clip.
- ★ **Keywords.** The buttons above a transcript or article show how often each
  project keyword comes up, and jump to the next place.
- ★ **Bulk add.** Paste a list of YouTube links, or bring in a spreadsheet
  (CSV), instead of adding videos one by one.
- ★ **New** in the Library shows only what teammates added since you last looked.
- ★ **Hide** tidies a source or a Library item away without deleting it.
  **Show hidden** brings it back.
- ★ **Arrow keys in the Library.** With an item open, `↑` and `↓` flip through
  the rest.
- ★ **Open to join.** Let anyone with a VERA account add themselves, so you
  don't have to invite people one at a time.

<!-- AUTHORING-HANDY -->

---

# Research

## Get in and find your project

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| **Sign in** | Opens a secure Amazon sign-in page, then brings you back. Accounts are by invitation. | Everyone | **Works**, with a stand-in for Amazon's page. The real sign-in was not tried. |
| **Welcome to VERA** | On your first visit, choose the name others will see. | Everyone | **Works** |
| **Projects** | Your home page: every project you are in, your role and who else is there. Click **VERA** at the top left to come back. | Everyone | **Partly**. The "last update" columns say "unavailable" or "Coming later". |
| **New project** | Starts a project. You become its Owner. On the home page, or in the project menu as **New project…** | Everyone | **Works** |
| Project menu | Switches project. It also holds **New project…**, **Project access…** and **Refresh projects**. | Everyone | **Works** |
| **Project access** | Shows invitations waiting for you (**Accept** or **Reject**) and open projects you can add yourself to (**Join as Researcher**). | Everyone | **Works** |
| **Sign out** | In the menu under your name, top right. | Everyone | **Works** |
| **Research / Authoring** switch | Meant to jump between the two halves. | — | **Not yet**. "Coming later". |
| **View settings** | — | — | **Not yet** |

## Work with other people

Open **Project settings** (the gear at the top).

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| **Invite by email** | Invites someone who already has a VERA account, with the role you pick. They must accept. **Withdraw** cancels it. | Producers | **Works**. Withdraw was seen, not pressed. |
| Change a role | Pick a new role beside the person's name. Making someone a Producer asks you to confirm. | Producers | **Works** |
| **Remove from project…** | In the **⋯** beside a person. They lose access at once. | Producers | **Works, by test** |
| **Hand ownership on…** | Passes the project to another Producer. You stay a Producer. | Owner | **Works, by test**. I stopped at the confirmation. |
| ★ **Open to join** | Anyone with a VERA account can join as a Researcher. | Owner | **Works** |
| **Narration pace**, **Delivery** | Two more pages in Project settings. | — | **Not yet**. They only show placeholder text. |
| **Comments** | A discussion on each source. The button shows how many are new. | Viewers read; everyone else can reply | **Works** |
| Mentions | Type @ and a name in a comment. | Anyone who can edit | **Partly**. The text is saved. An alert only reaches the desktop app. |
| **Planned downtime notice…** | Shows a message to everyone in VERA until a time you set. In the **Account ▾** menu. | The person who runs VERA | **Works** |

**What each role can do in Research**

| Role | Can do |
| --- | --- |
| Viewer | Open, play, search and copy. Read comments. |
| Researcher | All of that, plus add sources, log, edit, comment and hide. |
| Editor | The same as a Researcher in Research. The difference is in Authoring. |
| Producer | All of that, plus project settings and members. |
| Owner | A Producer who can also hand the project on and open it to joiners. |

## Add something to look at

Everything starts from **+ Add source** in **Sources**.

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| **Link**: YouTube | Paste a link. The video opens straight away while its transcript is prepared. | Anyone who can edit | **Works** up to the waiting line. Fetching real captions was not tried; no video sites could be reached. |
| **Link**: web page | Paste a link, then press **Add web page** in the small form that opens below the list. VERA reads the article text. | Anyone who can edit | **Works** for adding it. Reading a real page off the web was not tried. The Chrome extension gets better results. |
| ★ **Bulk add** | Paste many YouTube links, or use **Import CSV** and pick the column. **Preflight** checks the list first: how many are new, already here or unusable. Then **Create batch**. | Anyone who can edit | **Works** |
| **Typed** | An article or book you can't link to. Type its details and the first quote. **Save and add another** keeps going. | Anyone who can edit | **Works** |
| **PDF** | Choose a file, or give a public address. | Anyone who can edit | **Works** for a file. The address was not tried. |
| **File**: image | **File copy or preview**, then **Keep an image file copy**. Add a title, credit and licence. | Anyone who can edit | **Works** |
| **File**: audio | **File copy or preview**, then **Share an audio file preview**. Your teammates get a short preview; the original stays on your computer. | Anyone who can edit | **Works** |
| **Open in Desktop** | Would hand a file to the desktop app. | — | **Not yet** |
| ★ **Why this?** | An optional note, up to 200 characters, when adding a link. You can add or change it later from the top of the source. | Anyone who can edit | **Works** |
| **Cancel batch…** | Stops the unfinished videos in a batch. On the video's row while it waits. | Anyone who can edit | **Works** |
| **Cancel** | Stops one waiting video. | Anyone who can edit | **Broken** on the website today: it always reports an error. Use **Cancel batch…** |
| **Retry** | Tries a failed video again. | Anyone who can edit | **Works, by test** |
| YouTube search | Look for videos without leaving VERA. | Anyone who can edit | **Works, by test**, in the desktop app. Not on the website yet. |

## Find a source again

| Feature | What it does | State |
| --- | --- | --- |
| **Search** | Finds sources by title, author or publication. | **Works** |
| **Topic**, **Kind** | Shows only one Topic, or only videos, web pages, images, audio, articles or books. PDFs have no entry in **Kind**. | **Works** |
| **Text size** | **Standard** or **Large**. | **Works** |
| ★ **Hide**, **Undo**, **Show hidden** | Takes a source off the list. Its logged items stay in the Library. | **Works** |

## Watch a video and log clips

Open a YouTube source. The transcript is on the left, the player on the right.
YouTube itself could not be reached, so the player was tried with a stand-in.

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| Play from a word | Click any word in the transcript. The text follows along as the video plays. | Everyone | **Works** for the click. Following along passes by test. |
| ★ **Search transcript** | Counts the matches; **‹** and **›** step through them. `Ctrl+F` or `⌘F` | Everyone | **Works** |
| ★ **Keywords** | Buttons with a count for each project keyword. Click to jump to the next one. | Everyone | **Works** |
| Select words | Drag across them, or hold `Shift` and use the arrow keys. This starts a **New clip**. | Anyone who can edit | **Works** |
| ★ **In** and **Out** | Mark the start and end by ear or eye. VERA asks for the **Speech status**. If there is no speech, describe what is on screen and **Log clip** switches on. | Anyone who can edit | **Works** |
| Fine-tune the times | Use **‹** and **›**, press `↑` or `↓` in a time box, or type a time. | Anyone who can edit | **Works** |
| **Preview** | Plays just the clip. | Anyone who can edit | **Works** |
| ★ **Log clip · C** | Saves the clip to the Library, with **Topics** and **Context** if you add them. | Anyone who can edit | **Works** |
| ★ **Copy with citation** | Copies the words, times, source and a timed link. | Everyone | **Works** |
| **Logged clips** | The clips already taken from this video. Click one to play it. | Everyone | **Works** |
| ★ **Moments** | Points saved from Chrome. **Start clip here** begins a clip at one. | Everyone; editing needed to start a clip | **Works** for the list. Starting a clip passes by test. |
| Foreign-language video | Shows the English text and keeps the original beside it, linked by time. | Everyone | **Works, by test** |

## Read a web page and log quotes

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| **Text** | The article without the clutter. | Everyone | **Works** |
| **Search this page** and **Keywords** | The same as for a video. `Ctrl+F` opens the browser's own search here. | Everyone | **Works** |
| **Log quote** | Select words, add the **Speaker**, their title, **Topics** and a **Note**. The quote is marked in the text. | Anyone who can edit | **Works** |
| **New quote**, **Type a quote instead** | Type a passage yourself, for example when the page could not be read. You can attach a photo of it. | Anyone who can edit | **Works** to open. Saving with a photo passes by test. |
| **Edit selected quote** | Change a quote you logged. | Anyone who can edit | **Works, by test** |
| **Page picture** | A picture of the page as it looked, once one has been saved from Chrome. **Fit** or **100%**. | Everyone | **Works, by test** |
| **Select words**, **Draw box**, **Spotlight preview** | Highlight part of the page picture. | — | **Partly**. Saved highlights can be viewed. The tools to make one are switched off. |
| **Show images** | — | — | **Not yet** |
| **Details & citation** | The title, authors, publication, date and credit used when you cite it. | Anyone who can edit | **Works** |

## Use a book, article, PDF, picture or sound

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| **Type a quote** | Add another passage from a book or printed article. | Anyone who can edit | **Works** |
| **Add quoted person**, **Edit quoted person** | Say who is speaking. | Anyone who can edit | **Works, by test** |
| PDF reader | Turn pages, zoom, select text and press **Log selected text**. The page number is kept with the quote. | Anyone who can edit | **Works** |
| **Crop this still** | Drag a box on the picture. The crop is saved as a new still; the original is kept. | Anyone who can edit | **Works** by typing the size. Dragging passes by test. |
| **Edit metadata** | Change a picture's title, credit, licence or note. | Anyone who can edit | **Works** |
| Audio selections | Play the sound, set **In** and **Out**, name the part you want and press **Save selection**. | Anyone who can edit | **Works** |
| Audio roles | Call it a sound effect, ambience, music or speech. | Anyone who can edit | **Works** |
| **Relink original again** | Point VERA to the full-quality file if it has moved. | Anyone who can edit | **Works, by test** |

## Use what you have logged

Open **Library**. It holds every clip, quote, still and audio selection.

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| **All**, ★ **New**, **Mine** | Everything, what teammates added since your last visit, or only yours. | Everyone | **Works** |
| **Kind**, **Sort**, **Topic**, **Export status**, **Logger**, search | Narrow the list down. **Show all** clears it. | Everyone | **Works** |
| "1 new item above" | Appears when someone logs something while you are looking. **Show** takes you to it. | Everyone | **Works** |
| Item detail | Click an item to play it, see who logged it and **Open source**. ★ `↑` `↓` move through the list. | Everyone | **Works** |
| **Edit notes and Topics** | Change a clip's note and Topics. If someone else changed it first, VERA shows you both. | Anyone who can edit | **Works**. The clash screen passes by test. |
| **Copy excerpt + citation**, **Copy quote + citation** | Copies it ready to paste. | Everyone | **Works** |
| **Hide** and **Unhide** | In the **⋯** menu. Hides it from the Library and from Authoring. | Anyone who can edit | **Works** |
| **Delete…** | In the **⋯** menu. For quotes only; there is no undo. | Anyone who can edit | **Works** |
| **Export** | Asks for a clip as a video file. **Preset** offers **Project default** or **Editing MP4**. You must confirm you have the right to use it. | Anyone who can edit | **Partly**. The website puts it in line and says "Waiting for VERA Desktop". The desktop app makes the file. |

## Save things while you browse: the Chrome extension

It is called **VERA Research Capture**. These were run by an automated check in
a real Chromium browser, not clicked by hand.

| Feature | What it does, and how to get there | State |
| --- | --- | --- |
| Install it | In Chrome, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the extension's folder. It is not in the Chrome store. | **Works, by test** |
| **Connect to VERA** | In **Connection and privacy settings**. Enter your VERA address, then type the eight-digit code into the VERA window. It lasts 30 days. | **Works, by test** |
| **Log selected quote** | Select text on any page, then use the extension's button, the right-click menu, or `Ctrl+Shift+Y`. It keeps pictures of the page too. | **Works, by test** |
| **Save current page** | Keeps the page, its text and pictures of it. `Ctrl+Shift+U` | **Works, by test** |
| **Send YouTube video** | Adds the video you are watching, with a reason. | **Works, by test** |
| ★ Save a Moment | When sending a video, tick the time shown to save that point, with a note if you like. | **Works, by test** |
| ★ **Save image as still in VERA** | Right-click a picture on any page. | **Seen in code only** |
| ★ **Save audio in VERA** | Right-click a link to a sound or video file. | **Seen in code only** |
| **Add missing pictures to an earlier save** | If a picture failed, VERA gives you a repair code. Save the page again and enter it. | **Seen in code only** |
| **Disconnect all extensions** | If you lose the computer, open your VERA address with `/?chrome-connections` on the end. | **Works** to open; not pressed |

You choose the project each time, and nothing is sent until you press **Save**.

## The desktop app for Mac

The Mac app itself was **not opened**: it needs a Mac and a real sign-in. It has
the same **Sources** and **Library** as the website, plus the extras below.
"Works, by test" here means its screens were driven by an automated check with
stand-ins for the Mac.

| Feature | What it does | State |
| --- | --- | --- |
| **Set up this Mac** | Finds the tools VERA needs, makes its folders and turns on local work. **Download pinned model** fetches the file that turns speech into text. | **Works, by test** |
| Make transcripts on your Mac | Uses captions if there are any, or listens to the sound. | **Seen in code only** |
| Export clips | Makes the video files that people ask for, including from the website. | **Works, by test** for asking. A real export was not made. |
| Add a file where it is | Uses a video, sound or picture on your Mac without copying it. **Relink** finds it again if it moves. | **Works, by test** |
| ★ Offline copies | Opens saved transcripts without the internet. | **Works, by test** |
| **Project video worklist** | Every video in the project, with keyword hits. You can claim one to work on, flag it, or dismiss several at once. | **Works, by test** for keywords. The rest was seen in code only. |
| **Project keywords** | The words VERA looks for in every transcript. Anyone can suggest one; Producers approve. | **Seen in code only** |
| **Clip Library** | Select many clips and export them together. Mark clips as candidate, approved or rejected, and comment on them. | **Works, by test** in part |
| ★ **Export comments CSV** | Saves clip comments as a spreadsheet. | **Works, by test** |
| **Desktop notifications** | Tells you when transcripts or exports finish, or someone mentions you. Off until you turn it on. | **Works, by test** |
| **Language services** | Choose the language to translate into, and who does it. | **Seen in code only** |

There is no signed installer yet, so the app has to be built by hand.

## Research keyboard shortcuts

| Where | Keys | What happens |
| --- | --- | --- |
| Video | `Ctrl+F` or `⌘F` | Search the transcript |
| Transcript or article text | `←` `→` | Move one word |
| | `Shift+←` `Shift+→` | Select words |
| | `Esc` | Clear the selection |
| Transcript | `Enter` or `Space` | Play from this word |
| Search box | `Enter`, `Esc` | Next match, clear |
| New clip | `C` | Log the clip |
| **In** and **Out** time boxes | `↑` `↓`, `Enter` | Nudge the time, keep what you typed |
| Video timeline, after clicking it | `←` `→` | Back or forward 5 seconds |
| | `J` `L` | Back or forward 10 seconds |
| | `K` | Play or pause |
| | `Home` `End` | Start or end |
| Library list | `↑` `↓` `Home` `End` `Enter` | Move, open |
| Crop boxes | `↑` `↓` | Nudge the crop |
| Any menu or window | `Esc` | Close it |
| Chrome extension | `Ctrl+Shift+Y` | Log the selected quote |
| | `Ctrl+Shift+U` | Save the current page |

The extension uses the Control key on a Mac too. You can change both at
`chrome://extensions/shortcuts`.

## Not in Research yet

- Jumping to Authoring from inside Research.
- Making highlights on a page picture.
- Deleting a project. The settings mention it, but there is no button.
- TikTok, Instagram and Facebook.
- Bookmarks inside a video. Use Moments from the Chrome extension instead.

---

# Authoring

*This half is being checked now and will be added next.*
