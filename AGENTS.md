# Working on Bloodwarden

A port of Starwarden (Rust, Bevy 0.20) to Blood 0.0.26. Read [README.md](README.md) first for what it is and how to build
it, and [docs/TUTORIAL.md](docs/TUTORIAL.md) for how the code fits together. The Rust source is the reference for how the
game should behave and look.

## Loop

The commands here and in the README are for a Unix shell: on Windows, Git Bash.

1. Edit, then `blood test`. It checks what the tests reach and takes a few seconds.
2. To finish: `blood check`, `blood lint` (keep it at zero findings), then build **both** targets. `game/` must work on both.
3. For anything visible, run the demo (`BLOODWARDEN_DEMO`, see the README) and look at the pictures. Tests cannot see.

```sh
blood build bloodwarden.desktop.main --lto thin -o build/bloodwarden.exe
sh scripts/build-web.sh
```

Demo runs never save scores. To try saving without touching the player's real score, start the program with `APPDATA` set
to a scratch folder.

## Rules of the design

- **`game/` is pure.** It has `caps: []` and no FFI. Anything from outside comes in through `RawInput` or goes out through
  the `Gpu`, `Speaker` and `Store` services. A new need means a new operation on a service, in both hosts and in
  `fakes_tests.blood`.
- **Order matters.** `step` in `frame.blood` runs the systems in the order Bevy did. A state change takes effect at the
  start of the next frame, through `next_state`.
- **Leaving play.** Set `dead`; the system that did it sweeps at its end with `retain`. Until then it can still see the
  thing, as with Bevy's deferred commands. Things added during a loop go at the end and are not visited by it, so take the
  length before the loop.
- **Ids are never reused.** Harvesters and colonists refer to each other by id. A lookup that finds nothing means "gone".
- **Distances go through `delta` or `wrap_delta`,** never a plain subtraction, because the world wraps around.
- **`w.ps` is a snapshot** of the ship from before this frame's movement. AI, the camera and pickups read it on purpose, and
  so do the magnet's circle, the sprint bar and the scanner, as in Starwarden. The ship itself, its glow and collisions use
  `w.player`.
- **Keep the order of random draws.** The sky uses the first ones, which is why it is the same every time and matches
  Starwarden. Read a value into a `let` when two draws share an expression and the order matters.
- **The renderer is written once** in `render.blood`, in the GLSL that OpenGL 3.3 and WebGL2 share. Hosts add the
  `#version` line.

## Findings: Blood 0.0.26

- `let x = v[i]` on a struct that is not `Copy` makes a silent deep copy, and writes to it are lost
  ([#649](https://github.com/anomalyco/blood/issues/649)). So things in play are `Copy`: read one out, change it, write
  it back. `Bolt` holds a `Vec`, so it is changed in place through `w.bolts[i]`. The lint about large `Copy` structs is off
  for this reason.
- Integer overflow and underflow stop the program in release builds too. Guard every unsigned subtraction.
- `std.f32.clamp` lets NaN through as the value and stops the program when a bound is NaN. `step` and `gather_input` keep NaN
  out, and `no input, frame time or window can stop the game` in `game_tests.blood` tries to get it in.
- A package with wasm-only linker flags cannot run tests, so `web/` has none. Logic goes in `game/`, which can.
- A long session outgrows `f32`: sixty frames a second blur together after a day. Use `w.blink` for blinking, and `f64` for
  anything that adds up over time.
- Layers can only be provided in `main`, in tests or in `@export`s, so `main` opens the window and then provides them.
- `provide { std.Unsafe }` has to be the outermost block when a service has `@indirect` operations.
- A layer cannot capture something mutable. State goes in a `let` in the layer, behind a `std.sync.Mutex`.
- Defaults for fields must be constants: `-SHIELD_FALL` inside a struct literal is refused, a `const` is fine.
- A `priv` method or layer is visible only in its own file, even to other files in the namespace. A `priv` free function
  is visible to all of them.
- A list of literals in a `for` needs a type: `for x in [1.0f32, 2.0]`.
- Build releases with `--lto thin`. Without it, small functions are not inlined across a larger program
  ([#3423](https://github.com/anomalyco/blood/issues/3423)).
- `pkg/ui`'s canvas stops at 128 triangles ([#8427](https://github.com/anomalyco/blood/issues/8427)) and nothing in Blood
  plays sound yet ([#337](https://github.com/anomalyco/blood/issues/337)), hence our own hosts.

## Findings: platforms

- **Win32 without callbacks.** The window procedure is Windows' own `DefWindowProcA`; the game reads the message queue.
  While the player drags or resizes the window, Windows keeps control and the game stands still.
- **OpenGL 3.3** functions are looked up by name and called through `@indirect`. XAudio2 is COM: methods are called by
  their place in the object's table (`method` in `xaudio.blood`).
- `XAUDIO2_BUFFER` is packed, so its two addresses are split into 32-bit halves.
- **WebAssembly memory moves when it grows.** `host.js` makes a new view for every call and must never keep one.
- WebGL2 forbids reading a texture while drawing into it, so every bloom level is its own texture.
- Browsers may drop the graphics context, even while the page loads. `game_graphics_lost` makes everything again.
- Safari's touch identifiers can be huge or negative, so `host.js` hands out its own small ones.
- If a frame stops half way, the game's handle stays empty. `host.js` shows the first error and calls no more frames.
- Windows tells a window to resize itself for a display with another scale, but `DefWindowProcA` ignores that, so
  `fit_display` does it.
- Browsers do not count the *start* of a touch as permission to play sound, only its end. Tried in Chrome.
- Windows sends `WM_SYSKEYUP`, not `WM_KEYUP`, for a key let go while Alt is held.
- The files in `dist/` keep their names from build to build, unlike Trunk's. So never give them a long or `immutable` cache
  time in `vercel.json`: Vercel's default, asking whether a file has changed, is the right one.

## Findings: matching Bevy

- `ColorMaterial` blends by default, so everything is drawn back to front with plain alpha blending and no depth.
- Glows are drawn over the ship and do not blink with it. Overlay lines are two *physical* pixels wide.
- With HDR on, Bevy blends its UI into a 16-bit float picture after tonemapping. Text brighter than 1.0 therefore stays
  white until its alpha is quite low, and the "PRESS SPACE" line never visibly blinks. This was measured in the Rust build.
- Bevy ignores trailing spaces when it right-aligns text, and gives empty text no height.
- TonyMcMapface is very steep near black. Shrinking the table evenly put the dark sky about 14 levels out of 255 off;
  keeping a subset of its own nodes, dense near black, brings the average to 0.3. `tools/make_data.py` makes both data files.

To compare with the original, run both demos with the same switches (`STARWARDEN_DEMO...` and `BLOODWARDEN_DEMO...`) and put
the pictures side by side. The title screens should be the same to the pixel, apart from the name, its crimson
glow, the best score and the edges of letters.

## The title's glow

Bloom is done before the HUD is drawn, so HUD text cannot glow. `draw_title_glow` puts the same letters in the scene, very
bright, and the HUD's crimson ones go exactly on top.

## Tests

When you add a rule, break it on purpose once and see a test fail. An audit found eight rules that no test noticed.

## Diagrams

`docs/hosts`, `frame` and `colonist` are hand-placed SVG in a web page, each with a picture of it for Markdown. When a
change makes one wrong, edit the `.html` and take the `.png` again at 1200 pixels wide and 1.5 scale.

## Style

Follow `blood guide style`. Comments say why, in plain words. Tests are named as sentences and live in `*_tests.blood`.
Commit messages and pull requests carry no AI attribution.
