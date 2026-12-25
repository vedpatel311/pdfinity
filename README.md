# PDFinity

PDF tools that run in the browser. Upload a file, see which tools fit it, choose one, and download the result.
Files are processed on your own computer and are not uploaded.

Built with AI assistance (Claude).

## Files

| File | Job |
|---|---|
| `index.html` | The page and the library links |
| `style.css` | Colours and layout |
| `engine.js` | Shared helpers: open, save, draw, read text |
| `tools.js` | The list of tools. Add new tools here |
| `icons.js` | One line drawing for each tool |
| `app.js` | The screens: home, detected file, tool, download |

Libraries: pdf-lib (the @cantoo version, which supports passwords), pdf.js, JSZip, mammoth, docx.
They load from the internet, so the first visit needs a connection.

## Run it on a Mac

Open Terminal in this folder:

    python3 -m http.server 8000

This starts a small web server for this folder only while Terminal is open. Visit http://localhost:8000.
Press Control + C to stop it.

## Put it online with GitHub Pages

1. Create a public GitHub repository and upload these files.
2. In the repository, open Settings, then Pages.
3. Choose "Deploy from a branch", then the `main` branch and the root folder. Save.

## Known limits

- PDF to Word, Word to PDF and PDF to CSV do not keep the exact layout.
- Very small size limits, the strongest compression, colour changes and Redact PDF turn pages into pictures.
- Scanned pages have no readable text, because there is no OCR yet.
- Existing PDF text cannot be edited.
- Reordering or deleting pages locks form answers and removes bookmarks.
