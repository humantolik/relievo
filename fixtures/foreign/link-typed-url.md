URLs as a save writes typed ones (`https\://x.y`, `www\.x.y`), which GFM reads as text (remark links them), next to syntax a later save keeps.

> [!note] Title $a$ see https\://example.com
> Body.

- [/] task see https\://example.com
- [X] done see www\.example.com

Text $a$ ^[n] \#b www\.example.com

a.www.example.com/\_z $a$ and a.www.example.com/&amp;z $b$

see me\@example.com $a$

> [!tip] Title see https\://example.com $a$
> ---

| URL                               | Math |
| --------------------------------- | ---- |
| a https\://example.com $a$ \#c    | $b$  |

<foo\+@bar.example.com> is no autolink, and the address in it no link either (BB-07).
