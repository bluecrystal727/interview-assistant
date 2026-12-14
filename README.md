# Interview Assistant

A Windows desktop app for interviews where AI assistance is permitted. It captures system audio, streams cloud captions during speech, and streams suggested talking points and answers into an always-on-top window.

## Start on Windows

1. Install Node.js 24 LTS from https://nodejs.org.
2. Extract this entire ZIP into a folder, such as Documents/InterviewAssistant.
3. Double-click Start-Windows.cmd. The first run downloads dependencies.
4. Open **Session setup**. On a fresh portable build, **Local Whisper** is ready for offline transcription. Choose **OpenAI Realtime** in Session setup for live cloud transcription. Select **OpenAI**, **Claude**, or **Gemini** as the answer provider and enter its API key. Paste your Resume and the job description into their own fields, then click **Apply settings**.
5. Use headphones. Start listening, then have another person speak in your meeting or play a sample question on your computer.
6. Click a recruiter paragraph to stream an answer. For a typed question, click **Ask AI**, press Enter, or use the shortcut.
7. Check **Transparent mode** in the toolbar to enable **Overlay opacity** and request Windows capture exclusion. The slider fades backgrounds and controls from 100% down to 35%. Question, answer, and caption text stays fully opaque. Drag the app title to move the window. Minimize to hide it in the Windows system tray. Click the tray icon to reopen the window or right-click it and choose **Quit** to exit.

If the tray icon appears and the window is missing, right-click it and choose **Move window to primary display**. If the window still does not appear, choose **Restart in compatibility mode** to use an opaque window with software rendering. You can also switch **Transparent mode** off from the tray menu for remote access. Turning it on in compatibility mode restarts the app in standard display mode.

## Ask AI shortcut

**Ctrl+Space** asks about the typed question or the latest captured turn. A question the app filled in, for example by clicking a caption, is replaced by the newest caption on the next press; a question you typed or edited is used as written. In **Session setup**, enter another combination such as **Ctrl+Alt+A** and click **Set shortcut**. Windows may reserve some shortcuts or another app may already be using them. The active shortcut appears in the footer.

## Capture on-screen questions or subtitles

1. Click **Select screen text**, then drag a box inside the window with the question or subtitles. The window under the starting point becomes the capture source. The assistant hides while you select, and **Esc** cancels.
2. The selected region follows that window when it moves or another window covers it. The pointer hides the text under it, so text from the line under the pointer down is skipped until you move the pointer away; lines above it are still read. If the source is minimized, closed, or unavailable, scanning pauses until the source returns or you select again. Reselect after resizing or moving the text within the window. Click **Stop screen text** to end capture.
3. Use screen scanning or system audio at any one time. To switch, stop the active capture first. Screen scanning follows rolling captions as lines scroll. When the meeting app corrects its newest words, the caption takes the correction instead of repeating the sentence. Words misread by OCR, such as "rn" read for "m", keep their first reading, while a changed word such as "project" to "product" is taken as a correction. A sentence that already ends with punctuation is not rewritten. The app never listens to your microphone. The AI's answer counts as your answer: when you ask for an answer, the captions on screen are finished and stay in the list, and the recruiter's next words start a new paragraph, even while the earlier captions are still visible above them. A new question never replaces an earlier caption; only a correction of one word, or two words in a long caption, updates it. Speaker names, such as `Dana Smith:` or a name on its own line in Teams, are left out of the caption text. The recruiter's words also start a new paragraph when the scan sees your own caption. Your caption is labeled **You**, either as `You:` before the text or as `You` on its own line, or with your display name. Apps such as Microsoft Teams use your name, so enter it in **Your name in captions** in Session setup. Any interviewer caption that appears after your statement starts a new paragraph, even if it repeats or continues an earlier question. Interviewer text still shown above your caption is not repeated. Late corrections from the meeting app update the current paragraph. When speaker labels are unavailable, the recruiter’s words stay in one paragraph until new text appears after 8 seconds without new words, the previous caption leaves the scan area, or the paragraph reaches 2,000 characters. A question that reappears after it left the scan area is recorded again. Add your API key and apply settings to generate live answers.

## Interview prep and session files

- Add your résumé and job description in **Session setup** and configure an answer provider. Edit **Interview prep prompt** to customize generation, then click **Generate Q&A** in the prep panel. Generation sends the résumé, job description, and notes to the selected provider.
- Search the panel by keyword or click **Ask AI** to see similar prepared questions while a live answer streams. Matching uses local text. Auto-answers do not change the panel, and **Ask AI** leaves it alone while you are typing in the search box or editing a pair. Edit pairs in the panel and use **Save DOCX** to keep your changes. Saving skips empty pairs and selects any answer that has no question. **Open DOCX** adds pairs from Word documents with separate `Q:` and `A:` paragraphs.
- Follow-ups use up to three recent captions and three completed question-and-answer pairs. The AI's earlier answers are treated as what you said.
- **Session log** shows each question and the AI's answer. Save a copy as TXT before closing the app or choosing **New interview**, which clears the in-app conversation.
- Import and export settings JSON in **Session setup**. Exported files include interview context and prompts, and omit API keys. Review imported values and apply them. Use **Set shortcut** to activate an imported shortcut.

The app works in English. Transcription is set to English, and answers are written in English. Screen OCR runs locally with Windows Media OCR, using an installed English recognizer, or your Windows profile languages if none is installed. Images are cropped and processed in memory. Recognized text can be included in an AI answer request when you ask for an answer.

Each answer provider uses its own API key. Get keys from the [OpenAI API platform](https://platform.openai.com/api-keys), [Claude Console](https://console.anthropic.com/settings/keys), or [Google AI Studio](https://aistudio.google.com/app/apikey). For Claude, use a workspace-scoped API key. Leave **Answer model** blank to use the displayed default, or enter a supported model ID. OpenAI cloud transcription still needs an OpenAI key even if you choose Claude or Gemini for answers.

## Offline Whisper on Windows

The Windows x64 portable build includes the Whisper CPU runtime and the English `base.en` speech model. On first launch, click **Start listening** to transcribe locally without an API key. If you already saved another speech-to-text provider, switch to **Local Whisper** in Session setup and click **Apply settings**.

For an existing custom installation, expand **Custom Whisper files** and enter its executable or model path. A blank field uses the corresponding bundled file. Live AI-generated answers use the configured answer provider.

## Behavior

**System prompt** in **Session setup** shows the full prompt used to generate answers. Edit it and click **Apply prompt** to use your version on the next answer without restarting listening. Clear the field and apply it to restore the default. The default asks for a complete spoken answer in English, with a STAR example for experience questions and KEYS, NOTE, and CODE as needed. Saved copies of the earlier default prompts are upgraded automatically; a prompt you edited is kept.

**Answer length** in **Session setup** sets how long answers are: **Short** (2–3 sentences, about 20 seconds), **Standard** (5–8 sentences, about one minute, the default), or **Long** (10–14 sentences, about two minutes). Click **Apply settings** after changing it. The length is sent with every request, next to the question, because models follow it there far more reliably than a length written in the system prompt. Avoid writing a different length in a custom system prompt, since the two would conflict. Greetings use a single SAY line. Add optional interview context in Notes and click Apply settings.

- **Start listening** opens Windows system audio, which feeds interviewer captions. The microphone is never used.
- With OpenAI Realtime, transcription segments end after 400 ms of quiet. Local Whisper and other OpenAI transcription models end a segment after 1.2 seconds of quiet, because each segment is processed as a separate request. The app joins interviewer segments into one paragraph across pauses and starts a new paragraph for speech after you ask for an answer. Speech recorded before you asked stays with the answered paragraph. A paragraph also ends at 2,000 characters. Recruiter captions omit sound labels such as music and applause. OpenAI Realtime streams audio during speech and shows partial captions as they arrive. If its connection drops, the app reconnects up to three times; speech during the reconnect is not transcribed. Local Whisper processes each segment after its pause. Long speech is split at 20 seconds.
- Auto-answer is off by default. Turn it on to start generating 0.8 seconds after a final interviewer transcript arrives. If the interviewer resumes speaking within that time, the app waits for the next pause and answers the whole turn. Use **Ask AI** when you want to choose which questions to send.
- Click a recruiter paragraph to send its full text for an answer. Ask AI, the shortcut, and auto-answer give an answer of the selected **Answer length**; the **Short** button gives one you can say in 20 seconds. **Use latest turn** fills the question box for editing. Use **Short**, **Explain**, **Negotiate**, **Ask them**, **Strategy**, or **Summarize** to choose a response format.
- A new answer cancels an older answer. Cancel answer leaves audio listening active. Stop discards unfinished audio and cancels pending requests while retaining the displayed transcript.
- Up to four audio segments can queue. If processing falls behind or transcription fails, listening stops with an error so you can reconnect.
- Model names are editable. OpenAI defaults to `gpt-6-luna` for live answers and `gpt-live-transcribe` for cloud transcription. Answers stream through the Responses API. Luna uses `none` reasoning effort. GPT-5 Mini uses `minimal`.

## Verify screen sharing on your Windows PC

**Transparent mode** requests Windows capture exclusion for the main window and screen picker. It is off by default for new installations. If you upgrade from a version that always requested capture exclusion, Transparent mode starts on. Turn it off from the toolbar or tray if you need it off. The footer shows whether the app has requested capture exclusion. Verify screenshots or sharing with your specific capture tool, since the result depends on the capture method. Minimize the assistant before taking a screenshot if your tool shows it or leaves a black rectangle.

1. Open the app and type a recognizable test question.
2. Join a test meeting from a second device.
3. In Chrome, share your entire screen. Inspect the received video on the second device.
4. Move, resize, minimize, and restore the assistant while sharing.
5. Repeat with Chrome window sharing and with the actual interview meeting service.

Exclusion depends on the Windows version, graphics/capture path, and app versions. It is not guaranteed for every recorder or remote desktop tool. An external camera can still see your monitor. Windows 11 is the intended platform. macOS and Linux support is not provided.

## Data handling

Applied session settings, the system prompt, and API keys are saved in an encrypted file in the app's user data folder. The app restores them on the next launch under the same Windows account. Recording starts when you click Start listening.

Clicking Start listening starts capture. With OpenAI Realtime selected, detected speech from system audio streams to OpenAI as you listen. With Local Whisper selected, the app processes audio on your PC and removes its temporary WAV and transcript files after each segment. The visible question, recent interviewer transcript, Resume, job description, and Notes go to the selected answer provider. Screen video is requested to obtain system audio, but frames are never rendered, uploaded, or saved by this app. OpenAI Responses requests use store=false. Provider-side data handling follows your API account's policies.

Applied keys stay in the Electron main process for the session, and the corresponding password fields are cleared. Leave a key field blank to reuse the key for that provider while changing context or models. Provider errors are converted to fixed messages so credentials and request data are not forwarded to the interface or Electron IPC error logs. Node integration is disabled in the renderer, context isolation and sandboxing are enabled, and remote navigation is blocked.

## Developer commands

Run these commands from the extracted folder.

```sh
npm ci
npm run check
npm test
npm start
```

On a Windows machine, run `npm ci` and `npm run dist` to build the portable executable. Share only `dist/Interview-Assistant-<version>-<arch>.exe`. Electron and the app are bundled, so users can open the executable directly without Node.js or an installer. The build uses `build/icon.ico` and is unsigned unless you configure code signing. The build reads the x64 CPU binaries from the project’s `whisper/` folder. For a fresh source checkout, populate that folder with the [whisper.cpp Windows x64 CPU release](https://github.com/ggml-org/whisper.cpp/releases), the [base.en model](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin), and the app-local Visual C++ runtime files named in `package.json` before packaging.

The UI uses plain HTML/CSS/JavaScript to avoid a frontend build step. The Electron main process handles API calls and capture settings. The audio worklet performs speech segmentation.

## Validation and limits

The regression tests simulate audio, API calls, and the native window. To check live latency, play a spoken question through your normal meeting output device. Look for partial captions during the question and a final caption after the pause. With Auto-answer enabled, measure the time from the end of speech to the first visible words.

The audio meter distinguishes a quiet source from a transcription failure. A source ending stops capture; a suspended audio context produces a startup error. Incomplete or empty answer streams display an error and retain any partial text rather than reporting success.

Use **Test system audio (no API key)** before entering credentials to check the Windows output route and meter. This mode captures locally for the meter and never queues transcription or answer requests. Press Stop before starting normal listening. Stop also works while capture is opening; any tracks returned after cancellation are immediately released.

If npm reports cache permissions, use a writable cache in PowerShell before installing:

```powershell
$env:npm_config_cache = Join-Path $PWD '.npm-cache'
$env:ELECTRON_CACHE = Join-Path $PWD '.electron-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $PWD '.builder-cache'
npm ci
```

These settings address cache permissions only; npm, Electron downloads, and electron-builder downloads still need network access. The desktop automation helper was also unavailable in this development session, so no visual verification of the current app was completed.

Official references

- https://www.electronjs.org/docs/latest/api/base-window#winsetcontentprotectionenable
- https://www.electronjs.org/docs/latest/api/desktop-capturer
- https://developers.openai.com/api/docs/guides/transcription
- https://developers.openai.com/api/docs/guides/streaming-responses
