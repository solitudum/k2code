# Design canvas

An agent can draw designs, such as screens, layouts and variations, on a canvas that belongs to the thread. You view the boards in the **Design** tab of the right panel, move them around, retype their text and comment on any element. The agent reads your changes before it edits a board again.

## Start a design

- Ask the agent to design something, or start a message with `/design`. `/design` opens the Design tab and tells the agent to draw on the canvas.
- Attach a screenshot and send `/recreate` (with an optional note) to turn it into an editable board with its colors and type in a shared style set.
- Open the Design tab yourself from **Open canvas** in the thread details card, the right panel's add menu, or **Show design canvas** in the command palette. When the right panel is closed, it also opens on the Design tab when the agent draws a new board.

A one-off chart or diagram still appears in the reply as a [visual reply](./html-renders.md); the canvas is for design work you will iterate on.

## Work on boards

- **Pan and zoom**: drag the empty canvas, scroll, or pinch. The buttons in the corner zoom and fit every board.
- **Move a board**: drag its title. Boards snap to align with nearby boards and keep a gap between them so they do not overlap.
- **Tidy up**: select **Tidy up** in the bottom-right corner to arrange every board into neat, non-overlapping rows.
- **Select**: click an element. `Shift+Enter` or the arrow button next to it selects the element that encloses it, and `Enter` steps into its first child. `Alt`/`Option`-click selects the element under the one you clicked, and repeating it walks down everything stacked there, such as text under a decorative overlay.
- **Retype text**: double-click a heading, paragraph or button label, or select it and press `Enter`, then type and press `Enter`. `Esc` cancels. Only an element that holds just text can be retyped; ask the agent for anything else.
- **Format**: the card under a selected element makes it bold, italic or underlined, aligns it, steps its text size, and sets its text or fill color. **Use the board's color** removes your color again. `Cmd`/`Ctrl+Z` undoes your text and format changes, and `Shift+Cmd+Z` or `Ctrl+Y` redoes them, until the board reloads.
- **Comment**: select an element and write what should change in the same card. **Add to message** puts the comment in the composer, tied to that element, so you can collect several before you send them.
- **Pin a comment**: write the comment and choose the pin instead. It stays on the board as a numbered pin until you or the agent resolve it, and the agent sees open pins whenever it reads the canvas. The comments button in the bottom-right corner lists every pin, jumps to one, hides the pins, and sends all open ones to the agent in one message. A resolved comment can be reopened from its pin card.
- **Turn into code**: choose **Code** in an element's card, in full screen, or from a board's hover buttons, then pick your project's own stack or React + Tailwind, React Native, SwiftUI, or HTML + CSS. The request goes into the composer for you to send; the agent asks where the code should go if the thread has no project.
- **Shared styles**: the palette button in the bottom-right corner opens the style sets the agent made for this thread. Edit a color with the picker, retype any other variable, browse the set's icons, or edit its CSS and SVG directly. Saving reloads every board that uses the set and clears their undo history.
- **Sync with code**: in the Shared styles dialog, use **Import from code** to add a message asking the agent to create or update a shared style set from your project's design tokens. Turn **Sync with code** on for the thread to keep shared styles and the project's tokens matching: saving a change to a set's CSS adds a token update to your message for the agent to apply, and the agent also updates the project's tokens when it changes a style set itself. After changing tokens in code, use **Import from code** to bring them back to the canvas.
- **Preview at a size**: the preview size menu in the bottom-right corner, or in a full-screen board's header, shows every board, or only the selected one, side by side at a phone, tablet, laptop, desktop or custom width, each as tall as its content. A board that does not adapt is marked **Doesn't adapt to this width**. Boards cannot be moved or edited while previewing; choose **Board size** to go back.
- **Copy or save an element**: click an element, then use the buttons next to it to copy its image or save it as a PNG. Only that element is exported.
- **Share with someone**: hover a board's title, or click an element, and choose the share button. Your system's share menu opens with a PNG of just that board or element, ready for AirDrop, Messages, Mail or any other app in it.
- **Share several boards at once**: `Shift`-click each board, or its title, then choose **Share** in the bar at the bottom of the canvas. Each board is sent as its own PNG. `Shift`-click a board again to leave it out, and press `Esc` or click the empty canvas to clear the selection.
- **Download, copy or delete**: hover a board's title. Open the image menu to save the board as a PNG or copy it to the clipboard, or use the HTML button to download the board with its shared styles and icons. Deleting asks first and cannot be undone, but the agent can draw the board again.
- **Full screen**: hover a board's title and choose **Full screen** to view it scaled to the window. Use the header buttons or `←`/`→` to move between boards, share, save or copy a PNG, and keep retyping text, commenting or copying an element's image as on the canvas. Press `Esc` to close and return to the canvas as you left it.

If the agent changes a board while you retype or format it, your edit is refused with **Text not saved** or **Style not saved** and the board reloads with the agent's version.

## Clear the canvas

Choose **Clear canvas** in the bottom-right corner and confirm. On mobile, tap the trash can above the board list. This permanently deletes every board in the thread, including its revisions, text edits and comments. Shared styles and the **Sync with code** setting stay.

To keep some boards, ask the agent to remove just the ones you name.

## Compare and restore revisions

Hover over a board’s title and choose **Compare revisions**, or run **Compare design revisions** in the command palette. On mobile, open the board and tap the clock. Choose any two saved revisions under **Before** and **After**. The previous and current revisions are selected initially. Drag the divider or choose **Side by side** to compare them with their original styles.

With write access, choose **Restore** beside an older revision and confirm. K2 Code adds a new revision, so you can restore the one it replaced. The comparison shows the shared styles each revision used at the time. Restoring brings back the board’s content and uses the latest styles and icons from its earlier style set. If that set is gone or the revision had no set, the board keeps its current set. Other boards stay unchanged. If someone edits the board while you compare, refresh before restoring.

## Comment on mobile

Use `/design` to ask the agent for a design, or attach a screenshot and send `/recreate` to turn it into a board. Once the thread has boards, tap the paintbrush in the thread header, then tap a board to open it. Pinch to zoom.

Tap an element, write what should change and choose **Pin comment**. The agent can read open comments and resolve them when it updates the board. Tap a numbered pin to read, resolve or delete a comment. Open **Board comments** in the header to see all comments, including resolved ones you can reopen.

## Limits

- Boards use static HTML, CSS and SVG. Ask the agent to group related boards under a named style set. Changes to its styles and icons apply only to boards that use that set. Copies inherit the original board’s set unless you ask for another one. Scripts do not run, and images must be `https` or `data:` URLs.
- Exported PNG images render with system fonts and inline remote images when the host allows cross-origin access; remote images that block cross-origin loading can be missing from an exported image on the web.
- Sharing uses the system's share menu, which the desktop app has only on macOS. In a browser it needs a secure (`https`) connection and a browser that can share files, such as Safari. Where there is no share menu, the share buttons are hidden, and the bar for several selected boards saves their images instead.
- Each thread has its own canvas. Forking a thread, rolling it back or moving it to another environment leaves the canvas where it was. Deleting the thread deletes its canvas.
- Moving, retyping, formatting, previewing at a size, and sharing or copying images are only on web and desktop.
