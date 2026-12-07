"""Дизайн-система (design-system/vacante): токены сайта не расходятся с эталоном, цвета держат контраст,
шрифт покрывает казахские буквы и знак тенге, на страницах значки вместо эмодзи."""
import re
from pathlib import Path

import pytest

from vacante.site.build import ICONS, iconize, initial

ROOT = Path(__file__).resolve().parents[1]
TOKENS = ROOT / "design-system" / "vacante" / "tokens.css"
STYLE = ROOT / "vacante" / "site" / "static" / "style.css"


def _block(text: str) -> str:
    start, end = text.index("/* tokens:start"), text.index("/* tokens:end */")
    return text[start:end]


def test_site_style_starts_with_the_same_tokens():
    assert _block(STYLE.read_text("utf-8")) == _block(TOKENS.read_text("utf-8"))


def _luminance(hex_color: str) -> float:
    r, g, b = (int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    lin = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in (r, g, b)]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def contrast(a: str, b: str) -> float:
    hi, lo = sorted((_luminance(a), _luminance(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def _tokens(scheme: str) -> dict[str, str]:
    text = _block(TOKENS.read_text("utf-8"))
    light, dark = text.split("@media (prefers-color-scheme: dark)")
    found = dict(re.findall(r"--([\w-]+):\s*(#[0-9A-Fa-f]{6})", light))
    if scheme == "dark":
        found |= dict(re.findall(r"--([\w-]+):\s*(#[0-9A-Fa-f]{6})", dark))
    return found


def test_text_pairs_hold_wcag_contrast_in_both_themes():
    for scheme in ("light", "dark"):
        t = _tokens(scheme)
        for fg, bg in [("ink", "bg"), ("quiet", "bg"), ("ink", "surface"), ("quiet", "soft"), ("ink", "pill"),
                       ("on-accent", "accent"), ("on-brand", "brand"), ("brand", "bg"), ("on-hot", "hot"),
                       ("hot-ink", "hot-soft"), ("ok", "ok-soft"), ("warn", "warn-soft"), ("danger", "danger-soft")]:
            assert contrast(t[fg], t[bg]) >= 4.5, (scheme, fg, bg, round(contrast(t[fg], t[bg]), 2))
        # Рамки полей и чипов — элементы управления: 3:1
        assert contrast(t["control"], t["bg"]) >= 3, scheme


def test_letter_avatars_keep_white_letter_readable():
    t = _tokens("light")
    for name, color in t.items():
        if name.startswith("cat-"):
            assert contrast("#FFFFFF", color) >= 4.5, name
    assert initial("Cubanos", "horeca") == ("C", "var(--cat-horeca)")
    assert initial("Cubanos", None)[1].startswith("#")


def test_font_covers_kazakh_letters_and_tenge():
    TTFont = pytest.importorskip("fontTools.ttLib").TTFont
    cmap = TTFont(STYLE.parent / "fonts" / "onest-vacante.woff2").getBestCmap()
    assert all(ord(c) in cmap for c in "әғқңөұүһіӘҒҚҢӨҰҮҺІ₸№«»—≈")


def test_iconize_swaps_leading_emoji_for_svg():
    assert str(iconize("🔥 Срочно")).startswith('<svg class="i"') and str(iconize("🔥 Срочно")).endswith("Срочно")
    assert str(iconize("✈️ Написать в Telegram")).endswith("> Написать в Telegram")
    assert str(iconize("Откликнуться <b>")) == "Откликнуться &lt;b&gt;"
    assert {"flame", "phone", "chat", "user", "map", "pin", "zap"} <= ICONS.keys()


def test_server_cabinet_uses_brand_tokens():
    """Кабинет работодателя на p.vacante.kz держит свой стиль в TS: главные цвета те же, что в tokens.css."""
    style = (ROOT / "server" / "src" / "employer-cabinet.ts").read_text("utf-8")
    t = _tokens("light")
    for name in ("ink", "quiet", "line", "control", "accent", "brand", "pill", "hot"):
        assert f"--{name}:{t[name]}" in style, name
    assert "#1f6feb" not in style  # прежний синий
