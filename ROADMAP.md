# Roadmap

What is planned after the first release. There are no dates. The order inside a group may change, and anything marked *trial first* is made only if the trial goes well.

Something missing, or something here you need more than the rest? Say so in [Issues](https://github.com/KazeKaze93/nyxdiffusion/issues).

## Working beside ComfyUI
- Connect to a ComfyUI running on the same computer: its pictures come into the tray, to be picked, fixed, lettered and kept
- Run workflows made of core nodes in NyxDiffusion's own engine (*trial first*)
- Turn such a workflow into a simple tool: its author chooses which inputs are shown and shares it as one file
- Run a workflow again in your own ComfyUI with a new seed or prompt
- Your own workflow as a button, such as your upscale or your face pass: the picture goes to your ComfyUI, and the result comes back as a new version

## Your own way of working
- Pinned recipes on Generate: your whole setup, with its model, LoRAs and settings, by one press
- Chains: drafts, a pick, Hires fix, faces, colour and saving as one list of steps, run by one press and shared as one file. No graph
- A track of steps: the prompt, LoRAs, CFG and ControlNet changing along one picture
- More places in a pass where an add-on or a node of ComfyUI's core can be put in
- A command line, and a part of the [local API](docs/API.md) that stays the same between versions, with examples
- From your phone, in your home network: the queue, progress, picking drafts, Hires fix. Off until you switch it on, and only for a phone you have paired
- A request saved as a ComfyUI workflow
- When somebody asks: a built-in MCP server, so that an AI assistant can run the program for you. Off until you switch it on
- Projects: pictures, a recipe, references and a character kept together and opened where you stopped
- The queue put in another order by mouse or keyboard
- Fields of the form pinned, so that a recipe or a PNG does not change them
- Linked variants: words, LoRAs and references that change together
- X/Y/Z plot with fewer pictures: every pair of values at least once
- What was really applied, and what was not, in one place
- The source found by a file you once exported

## Other ways to see your work
Mock-ups of all of these come first, then the ones that prove useful are built. The usual list of pictures stays.
- A tree of a picture: its drafts, Hires fix and fixes as branches, to go on from any of them
- A map of pictures: like beside like, a whole region picked at once
- A canvas: pictures, references and notes laid freely
- A track of steps: when the prompt, LoRAs and ControlNet act
- How a picture was made, as a diagram to look at
- A scene from above: figures, camera and light, turned into regions and a pose

## Choosing among drafts
- A small local model that puts the likely ones first: the same for everyone at the start, then it learns from what you pick and reject. It stays on your computer, never deletes anything and can be switched off (*trial first*)
- Reject with a reason, if you like: hands, face, composition. The program counts them and proposes what to change
- What differs between two pictures: prompt, LoRAs, settings, each to be taken with one press
- Choosing by pairs: two pictures side by side, one key takes the better one
- A magnifier by object: every face, hand or marked place of a batch large in one grid
- A blind look: settings hidden, the order mixed
- Drafts tried in a finished cover or comic page before Hires fix

## Speed
- The whole queue planned: prompts encoded together, jobs grouped by model (*trial first*)
- A branch from the middle of a picture: another LoRA, CFG or end of the prompt, the composition kept
- Time and video memory told before you press Generate
- A finished calculation kept, so that a failure at the last step does not cost the whole generation
- Night shift: the queue works until the hour you set and gives the card up while you play (*trial first*)

## Models
- Pictures: FLUX.2 dev
- Video: LTX-2.3 and SCAIL-2, besides those under "Video and sound"
- Sound: Stable Audio 3, MiniMax Music 3, YuE2
- 3D: Pixal3D
- When somebody asks: SD 3.5, HiDream, Lumina 2, Fibo 2 and others that ComfyUI's core reads. Tell us which one you use

## Pictures
- Move a thing in a picture: click it, lift it off, the place behind it is filled in, then drag, resize or remove it
- Liquify, clone and heal by brush, a paint brush
- The best of several versions of a picture, joined by brush: a hand from one, a face from another
- Click a thing in a picture to see its words and what could stand in their place (*trial first*)
- Inpaint: choose how much around the spot the model sees
- A good detail pinned, so that later passes leave it alone (*trial first*)
- Light layers, and PSD files with layers
- A face from a reference picture on SDXL and SD 1.5: PuLID, IP-Adapter FaceID (*trial first*)
- Better background removal: RMBG-2.0, Lucida (*trial first*)
- Larger sizes on Anima and Z-Image without repeated shapes (*trial first*)
- TIPO v2.1 for writing out short prompts (*trial first*)
- DAAM: see where in the picture each word of the prompt acted, to find why something leaks from one place to another (*trial first*)

## Video and sound
- Wan VACE 2.1: a control film and reference pictures, then repainting a part of a film
- A flaw in a finished film mended by itself: paint over it, and only that place in those frames is drawn anew, on MiniMax H3 too (*trial first*)
- HunyuanVideo 1.5
- RelayVSR for enlarging a film, beside SeedVR2
- More ways to enlarge a film: ObsSplat, TaoMate-RefVSR (*trial first*)
- Generated speech checked by listening to it again, with the missing words marked (*trial first*)

## Engine
- The next version of ComfyUI's core, with SDForcer for TRELLIS.2, several matching pictures at once in Qwen-Image 2.1, and RAVU upscaling
- More places to find a model file you do not have: CivArchive, Arc en Ciel, OpenModelDB

## Interface
- A choice of size for LoRA cards
- A sound file of your own for each event

## For everyone
- The whole way from a prompt to a saved picture without a mouse
- Everything moved by dragging can also be moved another way
- Work at 200 % size with nothing out of reach
- Pictures, buttons and progress named for a screen reader

## Storage
- Keep series for a number of days or up to a size

## Before it is called 1.0
No date, only conditions:
- It is known to work on other people's computers: cards with 8 and 12 GB, AMD, Linux
- Several updates in a row have kept everybody's pictures and settings
- Fix mends hands and faces reliably
- Its own code has been through a security review
- The stable part of the local API and the format of saved data no longer break between versions
- Someone new gets to a first picture without instructions
