---
title: Growing tomatoes on a balcony
tags: [garden, balcony]
updated: 2026-05-02
season:
  start: April
  end: October
---

Growing tomatoes on a balcony
=============================

A small balcony with six hours of sun grows more tomatoes than you would think. This guide covers the pots, the soil,
the water, and the three mistakes that cost the most fruit. It was written for a **south-facing** balcony; a west-facing
one works too, with *smaller* plants. Skip to [watering](#watering) if the plants are already in.

Pots
----

Use one plant per pot. A pot needs:

1. At least 20 liters of soil.
2. A hole at the bottom, with a saucer under it.
   Check the hole after rain: a blocked one drowns the roots.
3. A stake or a cage, put in *before* the plant:

   ```sh
   # Work out how many bags of soil to buy
   pots=4; liters=20; bag=40
   echo $(( (pots * liters + bag - 1) / bag ))
   ```

4. A label.
   - The variety
   - The date it went in
     - and the date of the first flower

### Which size

| Pot | Liters | Plants | Price |
|:----|-------:|:------:|------:|
| Small | 10 | herbs only | 4.50 |
| Medium | 20 | 1 | 9.00 |
| Large | 40 | 2 \| 1 with basil | 15.00 |
| `custom` | ~~60~~ 55 | [ask](https://example.com/pots "Pot sizes") | |

Watering
--------

Water in the morning, at the foot of the plant.  
Never on the leaves.

> The rule is *deep and seldom*, not a little every hour.
>
> > Except in a heat wave.
>
> - Push a finger into the soil.
> - Dry to the second knuckle? Water.

- [x] Saucers under every pot
- [ ] Timer on the tap
  - [ ] Test it for a day before you travel

<!-- A comment in the file does not show on the page. -->

### The timer

Set `start = "06:30"` and `minutes = 8` in `timer.toml`:

```toml timer.toml
[zone.balcony]
start = "06:30"
minutes = 8
skip_after_rain = true
```

```diff
- minutes = 5
+ minutes = 8
```

    An indented block keeps its spaces,
      and its <angle brackets>.

## Pots

A second heading with the same words gets an address of its own.

## Mistakes & fixes: what to do when it goes wrong

Yellow leaves at the bottom are normal; yellow leaves at the top are not. See <https://example.com/leaves>, or write to
someone at the garden club. A note on spelling: *colour*, naïve, 8 °C, “quotes”, and an emoji 🍅 all come through.[^1]

![A tomato plant in a pot](images/plant.png "Week six")

<div onclick="alert('no')">Raw HTML shows, <b>bold</b> included, but nothing in it runs.</div>

<script>alert('never')</script>

The reference style works too: [the seed list][seeds].

***

[seeds]: https://example.com/seeds
[^1]: The picture is from week six. By week ten it was taller than the railing.

    A footnote can hold a second paragraph.
