---
"@moonshot-ai/pi-tui": patch
---

As in a browser, a style in `@moonshot-ai/pi-tui/dom` keeps the value it has when it is set to `NaN`, a color style also when it is set to something that is no color, and a width, height, minimum, maximum, `flexBasis`, padding or gap also when it is set to a negative number. An `rgb` channel or an `indexed` color out of the range from 0 to 255 counts as the nearest end of it. Before, such a color could end the process in the next paint, and `NaN` or a negative size could make the content after the element disappear.
