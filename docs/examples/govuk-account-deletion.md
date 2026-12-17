# Reviewing a two-step account deletion flow with GOV.UK guidance

Claude reviewed two screenshots of a fictional account deletion flow and called
[`get_design_guidance`](../reference.md#get_design_guidance) for `button` on
`web`. The server returned the GOV.UK button page's sections, including "Warning
buttons", with their source URL, and Claude compared that guidance with the screens.

The server read a `design-system.json` with one guidance page. This repo's
example config does not include it:

```json
{
  "guidance": [
    { "component": "button", "platform": "web", "url": "https://design-system.service.gov.uk/components/button/" }
  ]
}
```

## Before

"Delete account" on the settings screen and "Yes, permanently delete my account"
on the confirmation screen had the same dark red fill and white text. The
[GOV.UK warning-button guidance](https://design-system.service.gov.uk/components/button/#warning-buttons)
keeps the warning style for the final confirmation and asks for a different style
on the step before it. It also says the text and context, not the red colour alone,
should make the consequence clear.

The review flagged the first button. It also found that the confirmation copy
already said what would be deleted, your profile and saved preferences, and that
the action cannot be undone.

## What I approved

Only the "Delete account" button instance on the settings screen changed, to a
neutral secondary appearance. GOV.UK asks only for a different style on the
initial action; choosing secondary was my design decision. The final button and the
shared button component kept the warning appearance. Moving the Cancel link
beside the button was an optional suggestion, and I kept it below the button.

## What the follow-up verified

A follow-up review of updated screenshots found that the two steps now look
different, and that the confirmation screen still states the consequence in its
heading, body and button label. The original warning-button finding was resolved.
I checked the prototype connections separately in Figma.

This conclusion covers only the GOV.UK button guidance examined. It does not
cover exact colours, contrast or other components.

## Attribution

The guidance summarized above, and the section heading "Warning buttons", come
from the [GOV.UK Design System button component page](https://design-system.service.gov.uk/components/button/).
Contains public sector information licensed under the
[Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
The Government Digital Service does not endorse this project or this example.
The account deletion flow and its screens are fictional.
