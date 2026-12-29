<p align="center">
  <img src="tutorial.png" width="100%" alt="How Bloodwarden works: one game, two hosts, three services, and a frame you can read from top to bottom">
</p>

<p align="center">
  <a href="../README.md">README</a> ·
  <a href="#one-game-two-hosts">Hosts</a> ·
  <a href="#the-frame">The frame</a> ·
  <a href="#the-wrap-around-world">The world</a> ·
  <a href="#enemies">Enemies</a> ·
  <a href="#pictures-without-image-files">Pictures</a> ·
  <a href="#sound-without-sound-files">Sound</a> ·
  <a href="#where-to-start-changing-things">Change things</a>
</p>

A tour of the code for someone who can program and wants to understand, change or borrow from the
game. It explains the ideas and points at the files; it does not walk through every line. The game
itself is about 5,400 lines in [`game/`](../game), and the Windows version around it about 1,000 in
[`desktop/`](../desktop).

If you are new to Blood, start with the first section. If you know the original,
[Starwarden](https://github.com/fancellu/starwarden), read
[Where did the engine go?](#where-did-the-engine-go) next. Otherwise skip to
[One game, two hosts](#one-game-two-hosts).

## Blood in five minutes

Blood looks a lot like Rust, with less punctuation. Five things carry most of the code:

- **Parameters borrow.** `fn height(e: Entry)` only reads `e`. A function that changes its argument says
  `mut`, and so does the call: `update_mines(mut w)`. You can see at every call what might change.
- **Functions can belong to a type.** `pub fn Game.add_score(mut g: Game, pts: u32)` is called as
  `g.add_score(100)`.
- **Enums carry data, and `match` must cover every case.** `.Some(x)`, `.None`, `.Walking`: a leading dot
  is short for the enum's name when the compiler already knows it.
- **`Copy` structs are plain values.** `let en = w.enemies[i]` takes a copy. Change it, then write it back
  with `w.enemies[i] = en`. You will see that pattern in every system.
- **A function says what it needs from outside.** `needs { Store }` in a signature means "this can read and
  write saved scores". A function without it can't, and the compiler checks. Whoever starts the program
  decides what `Store` really is. If you know ZIO, a service is like a `ZIO` environment type and a
  `layer` is a `ZLayer`.

One surprise: integer overflow and out-of-range indexing stop the program, in release builds too. So
`a - b` on unsigned numbers is only written where `a` can't be smaller.

## Where did the engine go?

Starwarden is built on Bevy, an engine that supplies the window, drawing, sound, and a way of organising
a game called an *entity component system*. Blood has no such engine, so Bloodwarden does without:

| In Starwarden, Bevy's... | is in Bloodwarden... |
| --- | --- |
| Entities and components | One `Vec` for each kind of thing, in the `World` struct |
| Entity ids | `u64` ids that are never reused; a lookup that finds nothing means "gone" |
| Systems, and the order they run in | Ordinary functions, called one after another in `frame.blood` |
| Resources | Fields of `World` |
| Messages | `Vec`s in `World` that their reader empties |
| Commands, applied after a system | A `dead` flag, swept away when the system ends |
| Renderer, bloom, tonemapping, text | `render.blood` and `font.blood` |
| Window, input, audio | A host: `desktop/` or `web/` |

This is less general than an engine, and easier to follow: there is no hidden scheduling, and you can
read a whole frame from top to bottom.

## One game, two hosts

This is the idea the project is built around. `game/` holds the rules, the art, the sounds, the HUD and
even the renderer, and touches nothing outside itself. That is easy to check, because a function that
used files or the clock would have to say so in its signature, and none does. Its
[`package.blood`](../game/package.blood) also says `caps: []`: this package can't give itself such access.

![The pure game package between a Windows host and a browser host, with three services implemented by each](hosts.png)

What it needs from outside, it asks for through three **services**:

```blood
/// Somewhere to keep one short text between sessions.
pub service Store {
    fn read() -> Option<str>
    fn write(text: str)
    /// Unix seconds.
    fn now() -> u64
}
```

`Speaker` plays recordings, and `Gpu` is a short list of drawing calls that OpenGL 3.3 and WebGL2 have in
common. Each host implements all three as **layers**. For `Store` that is a small file in the player's
app-data folder on Windows, and `localStorage` in the browser.

A host then only has to do this, over and over:

1. Collect the controls into a `RawInput`: what is held, what was pressed, the size of the window.
2. Call `App.frame` with it and the time since the last frame.

Starwarden switches between desktop and web code inside its files with `#[cfg(...)]`. Here the game's
files contain no trace of either platform.

The tests are a third host. Their layers, in [`fakes_tests.blood`](../game/fakes_tests.blood), do
nothing, so a test can play four minutes of the game in a moment, with no window and no sound.

## The frame

[`frame.blood`](../game/frame.blood) is the best place to start reading. Its `step` function lists every
system in the order it runs, in six steps:

| Step      | What happens                                                              |
| --------- | ------------------------------------------------------------------------- |
| `Input`   | Merge keyboard, gamepads and touch; handle start and pause                |
| `Logic`   | Ship controls, weapons fire, wave spawning, enemy AI, colonists           |
| `Move`    | Add velocity to position for everything that moves                        |
| `Collide` | Shots against enemies, enemies and shots against the ship                 |
| `Resolve` | Apply damage, destroy and respawn the ship, move the camera               |
| `Present` | Particles, screen shake, HUD timers; then sound, drawing and saving       |

The order matters. Collisions are tested after everything has moved, damage is applied after all
collisions are known, and nothing is drawn until the frame's outcome is settled.

![One frame: six system steps, the message lists above them, the World below, and the host's services](frame.png)

Two small functions on `World` decide what runs when:

- `playing` is true only while playing. The ship's own systems use it.
- `simulating` is also true on the game-over screen, so enemies keep flying behind the text. When paused,
  neither is true and the world stands still.

Changing between title, playing, paused and game over never happens in the middle of a frame. A system
sets `next_state`, and the change is made at the start of the next frame.

### Messages

Systems leave each other notes instead of calling each other. A bolt that hits something writes
`w.hurt(e.id, 1)`, which adds to the `damage` list. `apply_damage` empties that list later in the frame,
and is the only place where enemies are destroyed. Scoring, explosions, dropped shields and the Hive
bursting into Stingers therefore happen in one place, whatever did the damage.

Effects (`w.effect(...)`) and sounds (`w.play(.Laser)`) work the same way.

### Leaving the game

Removing something from a list while going through it is asking for trouble. So a system marks it
`dead`, carries on, and sweeps at its end:

```blood
w.mines.retain { m => !m.dead }
```

Until then the system can still see it, which a few rules rely on.

## The wrap-around world

Everything else leans on this idea. It lives in [`world.blood`](../game/world.blood).

The world is a cylinder 9,600 units around (`WORLD_W`). Fly right for long enough and you are back where
you started. Positions are kept between 0 and `WORLD_W`, and three helpers do all the maths:

```blood
pub fn wrap(x: f32) -> f32                    // put any x back onto the cylinder
pub fn wrap_delta(d: f32) -> f32              // shortest signed distance, going either way round
pub fn delta(from: Vec2, to: Vec2) -> Vec2    // shortest vector between two points
```

An enemy at x = 9,590 and a ship at x = 10 are 20 units apart, not 9,580, and `delta` says so. If you add
a feature and something behaves oddly in one spot, a plain subtraction that should have been `delta` is
the first thing to look for.

The seam can't be seen because **the camera never moves sideways**. Everything is drawn at its shortest
distance from the camera instead:

```blood
pub fn World.on_screen(w: World, p: Vec2) -> Vec2 { vec2(wrap_delta(p.x - w.cam.x), p.y) }
```

Something just across the seam gets a small offset like any other neighbour, with no special case.

## One input for three devices

`gather_input` in [`input.blood`](../game/input.blood) merges the keyboard, every gamepad and the touch
screen into one `PlayerInput`: a direction, and whether you are firing, sprinting and so on. Nothing else
knows which device is in use. The self-playing demo in [`dev.blood`](../game/dev.blood) simply replaces
it each frame.

Touch works as a virtual stick: the first finger on the left half of the screen becomes its centre, and
dragging away steers. `touch_layout` says where the buttons are, and both the input and the HUD ask it, so
the buttons you see and the areas you can touch can't drift apart.

## The ship and its weapons

[`player.blood`](../game/player.blood) holds the flight model: thrust with inertia, a top speed, and a
direction that flips when you reverse. Each frame it leaves a snapshot of the ship in `w.ps`. Enemies, the
camera and the scanner read that, and it stays valid while the ship is destroyed and waiting to return.

[`weapons.blood`](../game/weapons.blood) has the laser, the homing missiles and the smart bomb. None of
them removes enemies; they only hand out damage.

Powerups are timers in `Game.powers`, so several can run at once. Whoever cares asks
`w.game.power_on(.Speed)`. A time warp is a single number, `enemy_time_scale()`, that enemies and their
shots multiply into their time.

## Enemies

[`enemies.blood`](../game/enemies.blood) is the largest file. All six kinds share one `Enemy` struct with a
`kind`, and `enemy_ai` is one loop with a `match`, which keeps warping in, shooting and the bump when hit
in one place.

| Kind        | Behaviour                                                        |
| ----------- | ---------------------------------------------------------------- |
| `Harvester` | Roams, picks a colonist, descends, grabs them and rises          |
| `Wraith`    | Fast and erratic, heads for the ship                             |
| `Hive`      | Drifts slowly, takes three hits, bursts into Stingers            |
| `Stinger`   | Small, fast swarm unit                                           |
| `Stalker`   | Arrives when a wave drags on, darts around the ship, fires fast  |
| `Miner`     | Cruises the sky laying mines, from wave 6                        |

The Harvester is the only one with states of its own: `Roam`, `Descend`, `Rise`. If it gets to the top with
a colonist, both are gone, and a Wraith appears in its place.

In the void phase enemies are *elite*: red, faster, tougher, and quicker to shoot. That is one flag and a few
numbers, not separate code.

## Colonists and the rescue

Each colonist in [`colonists.blood`](../game/colonists.blood) is in one state at a time, and the whole game
turns on how they move between them:

![The states of a colonist: walking, abducted, falling, carried, sheltered, and lost](colonist.png)

The magnet powerup is a shortcut through this picture: it snatches a colonist from a Harvester, which
starts a fall, and then pulls them to the ship.

A Harvester and its colonist refer to each other by id, and either can vanish at any time. So nobody is
told. The colonist looks for their captor every frame:

```blood
if w.enemy_index(h) is .Some(n) {
    // ...still held: hang below it
} else {
    // The captor was destroyed.
    start_fall(mut c)
}
```

The same approach covers a Harvester whose colonist was taken, and a carried colonist whose ship is gone.

The [domes](../game/domes.blood) shelter two colonists each. A full dome shoots at Harvesters, aiming at
where they *will* be when the shot arrives, and holds its fire when the colonist below would not survive the
drop.

## Waves and the void

[`waves.blood`](../game/waves.blood) decides what arrives and when. `wave_spec(wave, phase)` turns a wave
number into a count of each enemy and does nothing else, which makes the difficulty easy to read and to
test. `arrivals` spreads them over time, and `run_waves` sends each one in when its moment comes.

`run_waves` also owns the big turning points: a cleared wave, the planet lost with its last colonist, and
the planet rebuilt after three waves in the void.

## Pictures without image files

[`meshes.blood`](../game/meshes.blood) builds every shape from coloured triangles when the game starts.
Colours are deliberately brighter than 1.0:

```blood
pub const C_CYAN: Color = rgb(0.1, 1.25, 2.1)
```

Each frame, [`scene.blood`](../game/scene.blood) copies what is on screen into one long list of triangles,
from back to front, and the graphics card draws it in one go. There are three kinds of triangle: solid,
soft glow, and letter. [`render.blood`](../game/render.blood) then turns that into the final picture:

1. **Draw the scene** into a picture that can hold any brightness.
2. **Bloom.** Make eight ever smaller, blurrier copies and mix them back in. Bright things spill
   light into their surroundings. That is the whole neon look.
3. **Tonemap.** Squeeze any brightness into what a screen can show, using a table that makes very bright
   colours fade towards white instead of clipping.
4. **Draw the HUD** on top, so text stays crisp.

The numbers come from Bevy, which is why the two games look the same.

The title is the one piece of text that glows. The HUD comes after the bloom, so `draw_title_glow` first
puts very bright copies of the same letters in the scene, exactly behind the crisp ones.

Letters are drawn from their outlines, in [`font.blood`](../game/font.blood), at the exact size they are
needed, and kept for next time.

## Sound without sound files

[`audio.blood`](../game/audio.blood) works out every sound at the start from oscillators and noise. This is
the whole of the menu blip, a tone that rises and fades within 0.09 seconds:

```blood
.Blip => render(0.09, 1) { r, _t, u => r.a.sine(lerp(900.0, 1300.0, u)) * 0.5 * (1.0 - u) }
```

Here `u` runs from 0 to 1 over the length of the sound. The host gets finished recordings and mixes them
outside the game's loop, so a slow frame can delay a sound but never break one up. Each sound plays at
most once per frame, so that twenty explosions at once don't deafen anyone.

## The hosts

**Windows** ([`desktop/`](../desktop)) calls Windows directly from Blood, with no C code.
[`main.blood`](../desktop/main.blood) opens a window and runs the loop,
[`window.blood`](../desktop/window.blood) collects the controls, [`opengl.blood`](../desktop/opengl.blood)
draws, and [`xaudio.blood`](../desktop/xaudio.blood) plays.

**The browser** ([`web/`](../web)) runs the same game as WebAssembly. [`web.blood`](../web/web.blood) is
little more than a list of calls, and [`host.js`](../web/public/host.js) answers them with WebGL2, Web
Audio and `localStorage`. [`quality.js`](../web/public/quality.js) comes from Starwarden: it watches the frame
rate, and lowers the resolution or drops the glow on devices that can't keep up.

A new drawing or sound operation therefore has four homes: the service in `game/`, a layer in each host, and
the test layer. The compiler names any you forget, except the JavaScript side, which you'll hear about when
the page won't start.

## Tests and the demo

`blood test` runs over a hundred tests in a few seconds. Most build a small world, run one system, and look at what
changed:

```blood
test "a shield is caught by the ship" {
    let w = world_at(vec2(X, 100.0))
    let _ = spawn_pickup(mut w, vec2(X + 5.0, 105.0), .Shield)
    update_pickups(mut w)
    assert w.pickups.is_empty()
    assert w.game.shields == 1
}
```

A few in [`game_tests.blood`](../game/game_tests.blood) play whole games. One of them mashes every control
at random, in windows of random sizes, to make sure nothing can stop the game.

Tests can't see. For anything visible, let the game play itself and look at the screenshots (in Git Bash on
Windows, after building as the [README](../README.md#build-and-run) shows):

```sh
mkdir -p shots
BLOODWARDEN_DEMO=./shots build/bloodwarden.exe
```

The README lists switches that show off one thing each, such as every enemy side by side.

## Where to start changing things

- **Tuning** (speeds, lives, fire rates, colours, names): [`consts.blood`](../game/consts.blood). `START_LIVES`
  is a gentle first change.
- **Difficulty**: `wave_spec` in [`waves.blood`](../game/waves.blood).
- **A new sound**: add it to `Sfx` in [`state.blood`](../game/state.blood), and the compiler will ask for
  its recipe in `synth`. Then add it to `SOUNDS` in [`audio.blood`](../game/audio.blood) yourself: nothing
  warns you, but without that it stays silent.
- **A new effect**: add it to `FxKind` in [`state.blood`](../game/state.blood), and the compiler will ask for
  it in `spawn_fx`.
- **A new enemy**: add it to `Kind` in [`enemies.blood`](../game/enemies.blood) and run `blood check`. The
  compiler lists nine places to fill in: size, score, toughness, colour, behaviour, gun and shape among
  them. Two more are up to you: put it at the end of `KINDS` in [`meshes.blood`](../game/meshes.blood), in
  the order `Art.enemy` counts them, and send it in by giving it a count in `WaveSpec` and a line in
  `arrivals`.

Before you change how something behaves, read the rules in [AGENTS.md](../AGENTS.md). They are short, and
each is there because breaking it caused a bug or would have.

## About the diagrams

Each is also a web page, with sharp text at any size: [hosts.html](hosts.html), [frame.html](frame.html) and
[colonist.html](colonist.html).
