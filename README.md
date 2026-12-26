# Evening Circle

**End the day with people, not a feed.**

A 20-minute circle before bed. Strangers light a lamp each, sit two minutes in silence, share good
moments from the day through one microphone, then put their phones face down and go to sleep.

![Four screens: a lit lamp and the question "How are you now?"; listening while someone speaks; the farewell; the dark night screen](docs/images/evening.png)

Built for the ETHChiangmai & Longevity Hackathon 2026, Longevity track.

## An evening

1. **Join.** Pick a name and agree to the rules: speak about yourself, don't interrupt, don't advise.
   No account and nothing to install. Add the circle to your calendar and it reminds you 15 minutes before.
2. **Light your lamp.** Hold it for two seconds: "Your day is done."
3. **Silence.** Two minutes, breathing with the light.
4. **The circle.** One microphone lies in the middle. Whoever wants it takes it, for ten seconds or for
   five minutes. You can also write, or just listen.
5. **Good night.** Two short questions, brush your teeth, phone face down. The lamp goes out.
6. **Morning.** Your diary already holds what you wrote in the evening. Add what stayed with you.

[Why these steps: the research behind them, and its limits](docs/why.md)

## What happens to your words

| What | Where | How long |
|---|---|---|
| Voice | Passes through LiveKit | We don't record it |
| Written moments | Server memory | Until the circle ends |
| Your name | Server database | Up to about an hour after the circle |
| Your diary | Only your device | Until you delete it. The browser may clear it too, so you can download a copy |
| "Before" and "after" answers | Your device | If you agree, the circle adds them to a count when it ends |

The diary keeps your own written words only, never anyone else's.

## Run it

You need Node 24.

```sh
npm install
npm run build
npm start          # http://localhost:4300
```

Without settings it runs three-minute practice circles, with written moments only. Settings are
environment variables:

| Variable | Meaning |
|---|---|
| `CIRCLE_AT` | When the evening circle starts, with a time zone: `2026-12-26T23:00:00+07:00` |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Turn on voice. All three, or none |
| `HOST`, `PORT`, `DATA_DIR` | Default to `127.0.0.1`, `4300` and `data` |

Phones allow the microphone only over HTTPS.

On a server with Docker, put the same variables in `.env` next to `docker-compose.yml` and run
`docker-compose up -d --build`. The app listens on `127.0.0.1:4300`; a web server in front must add HTTPS
and pass on `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` and WebSocket upgrades.

## How it works

One Node process serves the page, the API and the room; React draws the page. The hard part is
keeping one shared microphone honest on unreliable phones:

- The first tap wins. The microphone is shown as free only after LiveKit confirms that nobody can speak.
- It comes back by itself after 30 seconds of silence, a lost connection or a closed page. If a browser
  can't measure silence, it asks every five minutes instead.
- A restart in the middle of a circle keeps the lamps and the timing, and takes back every right to speak.
- The farewell waits for the last speaker, up to 30 minutes from the start.

## Tests

```sh
npx playwright install chromium
npm test             # rules, room, microphone, diary
npm run test:e2e     # three browsers go through a whole practice circle
LIVEKIT_SERVER=/path/to/livekit-server npm run test:voice   # two people pass the microphone
```

**Status:** these tests pass in desktop Chromium. Real iPhones and Android phones are not tested yet.

## License

[MIT](LICENSE)
