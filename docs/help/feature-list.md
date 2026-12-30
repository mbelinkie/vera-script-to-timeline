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
| **Works** | Done by hand in the running app, with made-up projects. |
| **Works, by test** | Not tried by hand. An automated check of this version does it and passes. |
| **Seen in code only** | It is built, but was only read, not run. Treat it as unproven. |
| **Partly** | Some of it works. The row says what is missing. |
| **Not yet** | The button is there but switched off, or the feature is planned. |
| **Broken** | It is there, but it failed when tried. |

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

### In Authoring

- ★ **Tab splits a row.** Press `Tab` in the narration to start a new row there.
  `Backspace` at the start of a row joins it back.
- ★ **Select words to see more.** A small bar appears for adding a picture,
  marking a stage direction, splitting, or stashing the words.
- ★ **Find a clip from the script.** Select words and press `Ctrl+Shift+F`
  (`⌘⇧F`). The Library opens with the closest matches first, ready to put on
  those words.
- ★ **Stash, don't delete.** Words, rows and pictures can wait in the **Stash**
  and come back later.
- ★ **Sort rows is only a trial.** Move everything about; the script does not
  change until you press **Accept**. You can even keep the new order and drop
  the edits, or the other way round.
- ★ **Trim with I and O.** Use **Refine clip** on footage in the script.
- ★ **Name a checkpoint** before a big change. **Restore** brings it back
  without losing anything since.
- ★ **Export prompter…** turns the script into plain text for a teleprompter.
- ★ **Clip Breaker.** While a long build runs, VERA offers a small game made
  from your own script.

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
| **Hand ownership on…** | Passes the project to another Producer. You stay a Producer. | Owner | **Works, by test**. By hand, only as far as the confirmation. |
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

There is **one script editor**. The original one has been removed,
and old links with `/classic` in them open the same script here.

**The tables from here to "Get the script out" were checked in the original
editor.** They still need checking in this one, where some names and places
differ. What was checked in this editor is under
[What was checked in this editor](#what-was-checked-in-this-editor), and
where the two disagree, go by that section. Parts of the editor still say
"Not available yet".

Three things only the original editor did are not here yet: sending a quote, a
still or a sound from the Library to the Stash, showing a Research still's
credit on screen, and the warnings about sound from the last build.

Authoring was tried on its own test server with made-up scripts. **There is no
button to it from Research yet**, and it opens from a private link rather than
the normal sign-in.

## Start a script

| Feature | What it does, and how to get there | Who | State |
| --- | --- | --- | --- |
| **New script** | Type a **Project name** and press **Start script**. | Everyone | **Works** |
| **Open a saved script** | Paste the script's address or its project ID. | Everyone in the project | **Works** |
| Rename the project | Click the name beside **Project ·** at the top. | Producers | **Works** |
| **Lock script for Editors** | A checkbox above the script. While it is ticked only Producers can edit; everyone else can read and comment. | Producers | **Works, by test** |
| Saving | Happens by itself as you type. The word **Saved** shows at the top. | — | **Works** |
| **Aa** and **Thumbnails** sliders | Make the text or the pictures bigger. This changes only your own view. | Everyone | **Works** |

## Write the words

| Feature | What it does, and how to get there | State |
| --- | --- | --- |
| **+ Add row** | Adds a new row of narration. | **Works** |
| **Spell check** | Misspelled words you type get a red underline. Right-click one for suggestions, **Add to project dictionary** or **Ignore**. Quotes and transcripts are never marked. | **Works, by test** |
| ★ Split a row | Press `Tab` where you want the break. | **Works** |
| Join two rows | Press `Backspace` at the very start of the second one. | **Works** |
| ★ Selected-words bar | Select any words and a small bar appears: **Add visual**, **Make stage direction**, **Split into new row**, **Stash words**. | **Works** |
| ★ **Make stage direction** | Marks words as a note to the speaker, in [brackets]. They are not read out. **Make spoken** turns them back. | **Works** |
| **Add section** | Puts a heading in the script. In the **▾** beside **+ Add row**. Rename it or remove it from its **⋯** menu. | **Works** |
| **Undo** | `Ctrl+Z` or `⌘Z`. The button says what it will undo. | **Works** |
| ★ **Recent actions ▾** | Lists your last changes, so you can see what Undo will take back. | **Works** |
| Redo | `Ctrl+Shift+Z` or `⌘⇧Z` | **Works, by test**, but only when a script is shared through accounts. It did nothing in a script on its own. |
| **Delete row** | In the row's **⋯** menu. It asks first, and you can undo it. | **Works** |

## Put pictures and sound on the words

| Feature | What it does, and how to get there | State |
| --- | --- | --- |
| **On Camera** | Every new row starts with the presenter on camera. Choose **Wide** or **Tight**. | **Works** |
| Picture over some words | Select the words, then **Add visual**. The words get numbered brackets. | **Works** |
| **Onscreen Placeholder**, **Need to Find**, **Visual Undefined** | Stand-ins for a picture you don't have yet. | **Works** for the placeholder |
| **Wall of Text** | Fills the screen with words you type. Use **+ Visual** on an empty row, then **Copy** to write the text. | **Works** |
| **Hold** | How many seconds a picture with no narration stays up. | **Works** |
| **Graphic…** | Adds a lower third (a name and title) over the selected words. | **Works** as far as choosing it. Placing one passes by test. |
| **Saved Research still…** | Adds a picture from the Library to the selected words. | **Works** as far as the picker. Placing one passes by test. |
| **Reselect range** | Change which words a picture covers. You can also drag its brackets, or move them with the arrow keys. | **Works, by test** |
| Move a picture to another row | Drag its card there. | **Partly**. Not tried by hand, and one automated check of it failed. |
| **Change type**, **Stash visual**, **Delete** | In a picture's **⋯** menu. | **Works, by test** |
| ★ **Refine clip** | Trim a clip in the script: step frame by frame and press `I` or `O`. **Reset to logged range** puts it back. | **Works** |
| **Add audio bed** | Runs music under one or more rows. In the row's **⋯** menu. **Edit music cue** changes its level and trim. | **Works** to add. Editing passes by test. |
| Transitions | A dissolve between two rows, or a fade up from black. Offered only where the two pictures allow it. | **Works, by test**. The sample script never offered one. |
| **Quote template…** | Chooses the look of new quote boxes. There is one look today. | **Works** to open |

## Use your Research in the script

Open **Library** at the top, or press `Ctrl+Shift+F` (`⌘⇧F`).

| Feature | What it does, and how to get there | State |
| --- | --- | --- |
| Browse | See clips, quotes, stills and audio. Filter by **Topic** or **Logger**, or tick **Show used**. | **Works** |
| ★ Find a clip for some words | Select the words and press `Ctrl+Shift+F`. The Library opens ready to put a clip on them, closest matches first. | **Works** to open. The matching order passes by test. |
| **Place in script** | Puts a clip in a gap, or beside a row. You can also drag it. | **Works** with the button. Dragging passes by test. |
| **Place quote** | Adds the quote to the narration with a quote box. Drop it on words to attach it without changing them. | **Works** |
| ★ **Place audio only** | Uses just the sound of a clip. Select words first. | **Works, by test** |
| **Preview** | Plays a clip before you place it. | **Partly checked**. The player opened, but YouTube could not be reached. |
| Compare with Research | Tells you when a clip has changed in Research since you placed it, and lets you keep or update it. | **Works, by test** |

## Set things aside: the Stash

The **Stash** is a holding area for ideas and cut material. Nothing in it is
part of the video.

| Feature | What it does, and how to get there | State |
| --- | --- | --- |
| **Add note** | Write yourself a reminder. Tick it off when it is done. | **Works** |
| ★ **Stash words**, **Stash row**, **Stash visual** | Moves something out of the script without losing it. | **Works** for rows and words. Stashing a visual passes by test. |
| ★ Stash several rows | **Select range** in a row's **⋯** menu, then click the last row. | **Works, by test** |
| **Restore…** | Puts a stashed row back. **Duplicate as new…** makes a copy. | **Works** |
| **Insert into narration…** | Turns a note into words in the script. | **Works** |
| Attach research | Add a clip to a note. | **Works, by test**. Quotes, stills and sound are **not yet**. |
| Sections, order and nesting | Group the Stash, move items, or put one under another. | **Works, by test** |

## Rearrange the script

| Feature | What it does, and how to get there | State |
| --- | --- | --- |
| ★ **Sort rows** | Shrinks every row to one line so you can move them about. It is only a trial: nothing changes until you press **Accept**. | **Works** |
| **Undo trial action**, **Discard all** | Step back, or drop the whole trial. | **Works, by test** |
| ★ **Keep sorting, undo edits** and **Keep edits, undo sorting** | In the **▾** beside **Accept**. Keep only half of what you did. | **Works, by test** |

## Go back to an earlier version

Open **History**.

| Feature | What it does | Who | State |
| --- | --- | --- | --- |
| **Save checkpoint** | Gives this version a name, such as "First cut". | Editors and Producers | **Works** |
| **Compare with now** | Lists what has changed since. | Everyone | **Works, by test** |
| **Approve** | Marks a checkpoint as approved. | Producers | **Works** |
| ★ **Restore** | Brings a checkpoint back as a new version. Nothing later is lost. | Editors and Producers | **Works, by test** |

## Write with other people

This needs a script shared through VERA accounts.
Every row here was checked **by test** only, except comments: those were read,
and a Viewer posted a reply.

| Feature | What it does |
| --- | --- |
| Live editing | Two people can type in the same script, even in the same row. |
| Who is here | Names of the people in the script, and where they are. |
| Working offline | Your typing is kept and joined up when you reconnect, or when you sign in again and open the script. VERA says so once it’s saved. |
| **Comments** | Discuss words, a picture, a row or the gap between rows. Mention people, reply, **Resolve** and **Reopen**. |
| ★ **Show contributions** | Highlights what others changed since your last visit. |

**What each role can do in Authoring**

| Role | Can do |
| --- | --- |
| Viewer | Read, preview and comment. |
| Researcher | The same as a Viewer here. |
| Editor | Write and change the script. |
| Producer | All of that, plus project settings and approving checkpoints. |

## Get the script out

| Feature | What it does | State |
| --- | --- | --- |
| ★ **Export prompter…** | Makes a plain text file for a teleprompter: the spoken words, with every stage direction in square brackets. It leaves out the Stash. Words with no camera choice are labeled `[OC]`; nothing unfinished in the script stops it. A second file records the beats. | **Works** to prepare both files. They were not downloaded. |
| **Latest build** | Shows problems from the last time the video was built, such as music that ends early. | **Not yet**. Only the original editor had it. |
| ★ **Play while you wait** | A small game, Clip Breaker, made from your own script. It is offered while a long build runs. | **Works, by test** |

## Build the video in DaVinci Resolve

**There is no button for this yet.** It is done with typed commands on a Mac
that has DaVinci Resolve Studio. None of it could be tried here, so every row
is **Seen in code only**.

| What you can do | What happens |
| --- | --- |
| Build a timeline | Makes a new Resolve timeline with the pictures, temporary narration, music and graphics in place, then checks it. |
| Prepare the media first | Gathers the clips and makes the temporary narration. Paid voices need you to confirm and set a spending limit. |
| See what an editor changed | Lists clips moved, trimmed, added or removed since the build. |
| Compare with today's script | Shows what changed in Resolve and what changed in the script, side by side. |
| Find the takes | Goes through a presenter's recording and lists every attempt at each passage. |
| Make a source list | Writes out your sources, ready for a YouTube description. |

## What was checked in this editor

What worked on 23 December 2026. It was tested at its old address, `/next/`,
which still works. The table also includes later additions.

| Feature | State |
| --- | --- |
| Typing, `Tab` to split, `Backspace` to join, Undo | **Works** in a small script. In a long sample script, saving stopped with **Sync failed** after a few edits. |
| First row of an empty script | **Works, by test**. Use **Add row**. |
| Selected-words bar | **Works** to open. It also has **Add comment**. |
| **Library**: browse, search, filter, and a clip player | **Works** |
| Placing a quote | **Partly**. The window opens and asks you to pick a spot. Placing one was not finished by hand. |
| Placing a clip | **Not yet** with its button |
| **+ Visual** on a row | **Not yet** in rows that already have narration |
| A picture's **⋯** menu | **Partly**. **Delete** works, and so does **Trim** on footage. Some types can be changed. The rest say "Not available yet". |
| **YouTube presentation**: show a clip as its YouTube page, with highlights and camera moves | **Works, by test** |
| Stash a row | **Works** |
| ★ **Sort rows** by keyboard | **Works** for selecting. Press `Space` to pick rows, `Shift+↑` `Shift+↓` for more, and `M` to choose where they go. |
| ★ Running time | **Works**. The bottom bar estimates the video's length from your word count and reading speed. Click it to change the speed. |
| **Project settings** | **Partly**. You can change the project name, reading speed, how long stills last, image zoom, image background, hiding black bars, the countdown before a Wall of Text, and highlights. |
| **Members** | On hosts that manage membership in Authoring, Producers can add members, change roles and remove members in **Project settings → Members**. A signed-in person without access can copy their member code from the script link and give it to a Producer. |
| **Prompter** | Open **Prompter** above the script to download the saved script for a teleprompter, with its matching beat file. |
| **Clip Breaker** | Build progress appears for the saved script. During a long build, choose **Play while you wait** to open the game. With reduced motion enabled, press `Space` or **Step ball** to advance play. |
| **Report a problem** | **Works** to open (the bug button). Nothing was sent. |
| **History** | **Works** to open, though it can take several seconds. |
| **Comments** | **Works**. Opening a discussion and replying were both tried. |
| Viewing as a Viewer | **Works**. Editing controls disappear and a note says why. |
| **View settings**, **Build**, and **Research** at the top | **Not yet** |
| **Wide** and **Tight**, **+ Comment on row** | **Not yet** |

## Authoring keyboard shortcuts

| Where | Keys | What happens |
| --- | --- | --- |
| Anywhere | `Ctrl+Z` or `⌘Z` | Undo |
| Shared scripts | `Ctrl+Shift+Z` or `⌘⇧Z` | Redo |
| Anywhere | `Ctrl+Shift+F` or `⌘⇧F` | Open the Library, for the selected words if there are any |
| Narration | `Enter` | New paragraph |
| | `Tab` | Split the row |
| | `Backspace` at the start | Join to the row above |
| | `Esc` | Leave the text |
| Picture and music brackets | `←` `→` `Home` `End` | Move the bracket |
| | `Enter`, `Esc` | Keep it, cancel |
| Picture range | `Alt+Shift+←` `Alt+Shift+→` | Change the selected words |
| Trimming footage | `I`, `O` | Set the start, set the end |
| Filmstrip and playhead | `←` `→` `Home` `End` | Step through frames |
| Choosing a range of rows | `↑` `↓`, `Enter`, `Esc` | Move, choose, cancel |
| Moving a row by its handle | `↑` `↓`, `Enter`, `Esc` | Move, drop, cancel |
| Menus | `↑` `↓` `Home` `End`, `Esc` | Move, close |
| Clip Breaker | `←` `→` or the mouse, `Esc` | Move, close |

Sorting and the clip player:

| Where | Keys | What happens |
| --- | --- | --- |
| **Sort rows** | `Space`, `Shift+↑` `Shift+↓` | Pick a row, pick more |
| | `M` | Move the picked rows |
| | `Ctrl+Z` or `⌘Z`, `Esc` | Undo a move, clear the selection |
| Clip player | `Space` | Play or pause |
| | `←` `→`, `I`, `O` | Step one frame, set start, set end |
| | `Esc` | Close the player |
| **YouTube presentation** | `Space` | Play or pause |
| | `←` `→` `Home` `End` | Step one frame, go to the start or end |
| | `Esc` | Cancel a drag or close a menu |
| Comments | `Ctrl+Enter` or `⌘Enter`, `Esc` | Post, close and keep your draft |

## Not in Authoring yet

- A **Build** button. Building the video still takes typed commands.
- A way to go to and from Research with one click.
- Playing the script from start to finish inside VERA.
- Tables on screen.
- Reviewing an editor's Resolve changes inside VERA.
- Uploading to Google Drive, and choosing how the finished video is rendered.
