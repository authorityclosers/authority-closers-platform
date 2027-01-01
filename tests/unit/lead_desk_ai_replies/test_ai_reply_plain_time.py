"""When a time is written down with nobody reading the words first, and when it never is: two
tables of made-up messages in English, Hindi and Marathi, in both scripts."""

import asyncio
import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from ac_platform.lead_desk.ai_replies import closing, plain_time, prompt, service, when
from tests.unit.lead_desk_ai_replies.test_ai_reply_closing import (
    PROPERTY,
    SOLAR,
    THURSDAY,
    TOPPERS,
    Chat,
    local,
)
from tests.unit.lead_desk_ai_replies.test_ai_reply_think import ScriptedModel

# In answer to "Thursday 12 Mar, 4:00 pm or Friday 13 Mar, 11:00 am?", on that Thursday morning.
BOOKED = {
    "Fri 13 Mar 11:00": """
Yes Friday at 11 is good
Friday 11 sounds good
Friday 11 is okay with me
We can come on Friday at 11
I can come at 11 on Friday
Ok let's fix tomorrow at 11 am
Tomorrow morning 11
Let's go with Friday 11
I'll take the second one
I choose the second one
Second slot please
The second time is good for me
11 am Friday
Friday, 11 am, thanks
Yes. Tomorrow at 11.
Hello, can I visit tomorrow at 11?
I will be there tomorrow at 11
See you tomorrow at 11
Book Friday 11 am for me
Ok done, Friday 11
Friday 11 👍
theek hai kal 11 baje
thik hai, kal 11 baje aata hoon
kal 11 baje hum aa jayenge
kal 11 baje aa jaunga
kal 11 baje milte hai
shukrawar 11 baje chalega
Friday ko 11 baje aaunga
doosra wala chalega
ji haan, kal 11 baje
kal 11 baje confirm
udya 11 la chalel ka?
udya 11 la bhetu
ho chalel, udya 11 vajta
shukravari 11 vajta yeto
udya 11 vajta nakki yeto
aamhi udya 11 la yenar
dusra chalel
जी हां, कल 11 बजे ठीक है
कल 11 बजे मिलते हैं
कल 11 बजे आ जाऊंगा
दूसरा समय ठीक है
शुक्रवार को 11 बजे आएंगे
उद्या ११ ला येतो
हो चालेल, उद्या ११ वाजता
शुक्रवारी ११ वाजता येतो
उद्या ११ वाजता भेटू
दुसरी वेळ ठीक आहे
आम्ही उद्या ११ वाजता येणार आहोत
उद्या ११ वाजता नक्की येतो
ठीक आहे, उद्या ११ वाजता
Friday 11 works
udya 11 vajta chalel
second one please
Friday 11 works for me
Yes, tomorrow at 11 am
Ok tomorrow 11
Tomorrow at 11 is fine
Tomorrow at 11 is good for me
Friday 11 am is perfect, thank you
Friday 11 suits me
Friday 11 suits us best
Let's do Friday 11
I would like to visit tomorrow at 11 am
I want to visit the flat tomorrow at 11
Please book my visit for Friday 11
Fix Friday 11
Confirm Friday 11
Friday 11 confirmed 👍
Friday 11 done
Friday 11 it is
Shall we do Friday 11?
Friday 11 will be fine
The second one works
second one
11 is good
11 am works
Friday please
We are coming tomorrow at 11 with my family
I will come with my wife tomorrow at 11
Friday 11 works, my wife will also come
Call me tomorrow at 11. What is the price?
Good morning, tomorrow 11 works
Yes please, Friday 11
kal subah 11 baje theek hai
kal 11 baje thik rahega
kal 11 baje chalega
haan kal 11 baje
ji kal 11 baje theek hai
main kal 11 baje aaunga
hum kal 11 baje aayenge
main kal 11 baje aa sakta hoon
kal 11 baje site visit karna hai
flat dekhna hai kal 11 baje
kal 11 baje flat dekhne aaunga
kal 11 baje family ke saath aaunga
kal 11 baje visit fix kar do
dusra wala theek hai
dusra
Friday 11 baje chalega
kal 11 baje best rahega
udya 11 vajta
udya sakali 11 vajta chalel
udya 11 la yeto
mi udya 11 vajta yeto
aamhi udya 11 vajta yeu
udya 11 vajta yein
ho udya 11 vajta chalel
udya 11 vajta barobar aahe
udya 11 vajta thik aahe
udya 11 la flat baghayla yeto
udya 11 vajta family sobat yeto
udya 11 vajta nakki
dusri vel chalel
कल 11 बजे ठीक है
कल 11 बजे ठीक रहेगा
हां कल 11 बजे
जी, कल सुबह 11 बजे
कल 11 बजे चलेगा
मैं कल 11 बजे आऊंगा
हम कल 11 बजे आएंगे
दूसरा ठीक है
शुक्रवार 11 बजे ठीक है
कल 11 बजे पक्का
कल 11 बजे फ्लैट देखने आऊंगा
उद्या ११ वाजता
उद्या ११ वाजता चालेल
उद्या ११ वाजता येतो
आम्ही उद्या ११ वाजता येऊ
हो उद्या ११ वाजता चालेल
उद्या ११ वाजता ठीक आहे
उद्या ११ वाजता नक्की
दुसरी वेळ चालेल
उद्या ११ वाजता जमेल
शुक्रवारी ११ वाजता चालेल
""",
    "Fri 13 Mar 17:00": """
kal 5 baje call karo
Tomorrow at 5 pm
tomorrow 5 pm please
Call me tomorrow at 5
Please call me tomorrow at 5 pm
Can you call me tomorrow at 5?
Let's talk tomorrow at 5
Let us meet tomorrow at 5 pm
Can we talk tomorrow at 5 pm?
Book the call for tomorrow at 5
Schedule a call tomorrow at 5 pm
I am free tomorrow at 5
I'm available tomorrow at 5 pm
Is tomorrow 5 pm ok?
Tomorrow evening 5 pm is better
Tomorrow at 5 p.m. please call
Call me tomorrow at 5, is there parking?
Call me tomorrow at 5 and send the location
Hi, call me tomorrow at 5. Thanks
No problem, tomorrow at 5
Please have someone call me tomorrow at 5
Sure, tomorrow at 5
kal 5 baje
kal shaam 5 baje
kal 5 baje call karna
kal 5 baje call kijiye
kal 5 baje call kar dijiye please
kal 5 baje baat karte hai
kal 5 baje baat kar sakte hai
kal 5 baje free hoon
kal 5 baje mujhe call karo
mujhe kal 5 baje phone kar do
kal 5 baje pakka
kal 5 baje done
kal 5 baje book kar do
kal 5 baje chalega kya?
kal 5 baje call karo, price kya hai?
udya 5 vajta call kara
mala udya 5 vajta call kara
udya 5 vajta phone kara
udya 5 vajta bolu
udya 5 vajta boluya
udya 5 vajta vel aahe
udya 5 la jamel
udya 5 vajta call theva
कल 5 बजे
कल शाम 5 बजे कॉल करो
कल 5 बजे कॉल कीजिए
कल 5 बजे कॉल करना
मुझे कल 5 बजे फोन कीजिए
कल 5 बजे बात करते हैं
कल 5 बजे बात कर सकते हैं
कल 5 बजे फ्री हूं
उद्या ५ वाजता कॉल करा
मला उद्या ५ वाजता फोन करा
उद्या ५ वाजता बोलू
उद्या संध्याकाळी ५ वाजता कॉल करा, धन्यवाद
""",
    "Fri 13 Mar 16:00": """
Can I come tomorrow at 4 pm?
I will come tomorrow at 4 pm
""",
    "Sat 14 Mar 11:00": """
parso 11 baje theek hai
परसों 11 बजे चलेगा
We will visit on Saturday at 11 am
""",
    "Thu 12 Mar 16:00": """
the first one is good
first please
pehla wala
pahila chalel
पहला वाला
पहिली वेळ चालेल
""",
    "Sat 14 Mar 12:00": """
Saturday at 12 is perfect
""",
    "Mon 16 Mar 11:00": """
Monday 11 am works for us
""",
    "Fri 13 Mar 15:00": """
Tomorrow 3 pm would be great
Please arrange a call tomorrow at 3 pm
Kindly call me tomorrow at 3 pm
Give me a call tomorrow at 3 pm
Ring me tomorrow at 3 pm
Can someone call me tomorrow at 3 pm?
You can call me tomorrow at 3 pm
Call me tomorrow afternoon at 3
kal dopahar 3 baje call karna
kal 3 baje call karo na
kal 3 baje call kar sakte ho?
kal 3 baje phone karna please
kal 3 baje chalega, thank you
kal 3 baje free hu, call karo
kal 3 baje sahi rahega
udya dupari 3 vajta call kara
udya dupari 3 la chalel
mala udya 3 la phone kara please
udya 3 vajta call karal ka?
कल दोपहर 3 बजे कॉल करें
कल 3 बजे फोन करना
कल 3 बजे कॉल कर सकते हैं?
उद्या दुपारी ३ वाजता फोन करा
उद्या ३ वाजता कॉल कराल का?
""",
}
LEFT_TO_A_PERSON = """
Friday 11 is tricky
Friday 11 is rush hour for me
Friday 11 doesn't suit
Saturday 12 is my anniversary
Friday 11 I drop my kid
Friday at 11 the plumber comes
Friday 11 we are in Goa
Tomorrow 3 pm I sleep
Tomorrow 3 pm is prayer time
Tomorrow at 3 I should be free
Tomorrow at 3 most likely
Tomorrow at 3 in all probability
Tomorrow at 3 fingers crossed
Tomorrow at 3 is what I am hoping for
Planning for tomorrow at 3
Tomorrow at 3, pending approval
Tomorrow at 3 is not ideal
Tomorrow at 3, my boss must agree
Still thinking. Tomorrow at 3
Need to talk to my dad, tomorrow at 3
Give me a day, tomorrow at 3
Nothing fixed yet, tomorrow at 3
Would tomorrow at 3 be too late?
Tomorrow at 3 looks bad
Tomorrow at 3 my phone will be off
I leave tomorrow at 3
My exam is tomorrow at 3
The bank visit is tomorrow at 3
Friday 11 again no
Second one looks hard
Second one clashes
second is late for me
the second one? my wife is out
kal 3 baje exam hai
kal 3 baje so raha hoon
kal 3 baje class hai
kal 3 baje bacche school se aate hai
kal 3 baje namaz hai
kal 3 baje gaon ja raha hu
kal 3 baje der ho jayegi
kal 3 baje dikkat hai
kal 3 baje umeed hai
kal 3 baje sochta hoon
kal 3 baje ka pakka bolunga baad mein
kal 3 baje boss se poochke
kal 3 baje problem hai
abhi final nahi, kal 3 baje
kal 11 baje mandir jana hai
kal 11 baje duty hai
dusra wala late hai
dusra wala dekhte hai
udya 3 la pariksha aahe
udya 3 la gavi jaychay
udya 3 la zopto mi
udya 3 la avghad vatatay
udya 3 vajta shalet jaycha
udya 3 vajta ushir hoil
udya 3 vajta mulga yeto
udya 3 vajta problem aahe
udya 3 vajta bagha jamtay ka
ajun tharla nahi, udya 3 vajta
udya 3 vajta tharvu
कल 3 बजे परीक्षा है
कल 3 बजे क्लास है
कल 3 बजे दिक्कत है
कल 3 बजे सोचता हूं
कल 3 बजे गांव जाना है
कल 3 बजे देर हो जाएगी
कल 3 बजे उम्मीद है
कल 3 बजे ड्यूटी है
कल 3 बजे बॉस से पूछकर
उद्या ३ वाजता परीक्षा आहे
उद्या ३ वाजता अडचण आहे
उद्या ३ वाजता गावी जायचंय
उद्या ३ वाजता उशीर होईल
उद्या ३ वाजता ठरवू
उद्या ३ वाजता शाळेत जायचं आहे
उद्या ३ वाजता बहुतेक
अजून ठरलं नाही, उद्या ३ वाजता
दुसरी वेळ अवघड आहे
Are you sure tomorrow at 5?
Tomorrow at 5, sure?
kal 5 baje pakka?
What? Tomorrow at 5?
Kya? Kal 5 baje?
Ka? udya 5 vajta?
About tomorrow at 5
about the call tomorrow at 5
Who are you? Tomorrow at 5
I have to pay school fees, tomorrow at 5
school hai, kal 5 baje
batch hai, kal 5 baje
my parents are coming, tomorrow at 5
my wife is coming tomorrow at 5
kal 5 baje free the
kal 5 baje call fixed hai
hum kal 5 baje free the
we were free tomorrow at 5
the bank is closed, tomorrow at 5
metro ka kaam hai, kal 5 baje
the flat is ready, tomorrow at 5
Is it far? Tomorrow at 5 will be tight
which day is good for you? Friday 11
Friday 11 is the first day of exams
I will be free only after 5 tomorrow
free after 5 tomorrow
Friday 11 to 12 free
tomorrow at 5 for 2 people
I am free, tomorrow is not
Friday 11 is difficult
tomorrow 11 is too early
kal 11 baje mushkil hai
kal 11 baje thoda jaldi hai
udya 11 vajta kathin aahe
kal 5 baje meri meeting hai
udya 11 vajta mazi meeting aahe
tomorrow 5 pm I have a doctor appointment
Tomorrow at 5 is my flight
Maybe we can talk, tomorrow at 5
Not confirmed yet, tomorrow 5 pm
abhi pakka nahi hai, kal 5 baje
Dekhta hoon, kal 5 baje
baghto, udya 5 vajta
Not sure yet. Call me tomorrow at 5
Let me check. Tomorrow at 5 pm
It might work, tomorrow at 5
Hopefully tomorrow at 5
Hopefully, tomorrow at 5 pm
tentative, tomorrow 5 pm
tentatively Friday 11
depends, tomorrow at 5
Friday 11 depends on my boss
tomorrow at 5, subject to confirmation
let me ask my husband. tomorrow at 5
Let me see, call me tomorrow at 4 pm
Friday 11 is a problem
Friday 11 is hard for me
Friday 11 am I am travelling
Friday 11 my son has school
Friday at 11 I will be in office
kal 11 baje office hai
kal 5 baje office mein hoon
kal 5 baje bahar hoon
kal 5 baje train hai
kal 5 baje shaadi mein jana hai
kal 11 baje se pehle
kal 5 baje time nahi milega
kal 5 baje dekhte hai
kal 5 baje shayad
kal 5 baje ho sakta hai
kal 5 baje try karta hoon
kal 5 baje batata hoon
kal 5 baje papa se puch ke
kal 5 baje, papa se puchna padega
wife se baat karke, kal 5 baje
kal 5 baje agar time mila
free hua to kal 5 baje call karo
kal 5 baje pakka nahi
kal 5 baje mat karo call
kal 5 baje nahi chalega
kal 5 baje thoda late hai
kal 5 baje meeting hai
kal 5 baje call hai mera
kal 5 baje call hai
mujhe kal 5 baje call karna hai kisi ko
main kal 5 baje call karunga
udya 5 vajta baghu
udya 5 vajta sangto
udya 5 vajta kaam aahe
udya 5 vajta mi baher aahe
udya 5 vajta jamnar nahi
udya 5 vajta avghad aahe
udya 5 vajta lavkar hoil
udya 5 vajta gadi aahe mazi
udya 5 la lagna aahe
udya 5 vajta navryala vicharte
udya 5 vajta, aai la vicharun
jamla tar udya 5 vajta
udya 5 vajta kadachit
udya 5 vajta doctor kade jaycha aahe
udya 5 vajta call aahe
udya 5 vajta bagaycha aahe
कल 5 बजे मुश्किल है
कल 5 बजे मेरी मीटिंग है
कल 5 बजे ऑफिस है
कल 5 बजे देखता हूं
कल 5 बजे शायद
कल 5 बजे थोड़ा जल्दी है
कल 5 बजे पति से पूछकर
कल 5 बजे हो सकता है
पक्का नहीं है, कल 5 बजे
कल 5 बजे ट्रेन है
कल 5 बजे नहीं हो पाएगा
कल 5 बजे मैं बाहर हूं
कल 5 बजे अगर फ्री हुआ
कल 5 बजे कोशिश करूंगा
कल 11 बजे बहुत जल्दी है
उद्या ५ वाजता कठीण आहे
उद्या ५ वाजता माझी मीटिंग आहे
उद्या ५ वाजता बघतो
उद्या ५ वाजता कदाचित
उद्या ५ वाजता खूप लवकर आहे
उद्या ५ वाजता नवऱ्याला विचारते
उद्या ५ वाजता बाहेर आहे
उद्या ५ वाजता जमणार नाही
उद्या ५ वाजता काम आहे
उद्या ५ वाजता गाडी आहे
नक्की नाही, उद्या ५ वाजता
उद्या ५ वाजता प्रयत्न करतो
उद्या ५ वाजता दवाखान्यात जायचं आहे
वेळ मिळाला तर उद्या ५ वाजता
Tomorrow at 5 I will be at work
Tomorrow at 5 I have a class
Tomorrow at 5 is not good
Tomorrow at 5 won't work
Tomorrow at 5 if my wife agrees
Tomorrow at 5, will confirm
I will confirm tomorrow at 5
Tomorrow at 5 I guess
I think tomorrow at 5
I'll try tomorrow at 5
Tomorrow at 5 but not fully sure
Tomorrow at 5 unless it rains
Tomorrow at 5 🤔
Friday 11 😕
Friday 11 clashes with my class
Friday 11 my boss is coming
Friday 11? I will be sleeping
Friday 11 I'm in a meeting
Friday 11 I am on call
I have a call tomorrow at 5
I have to visit my mother tomorrow at 5
I am visiting my doctor tomorrow at 5
I am coming home tomorrow at 5
Tomorrow at 5 is a holiday for us
the second one is difficult
second one maybe
the first is too early
second one, let me ask my wife
dusra wala mushkil hai
pehla thoda jaldi hai
दूसरा मुश्किल है
पहिली वेळ कठीण आहे
दुसरी वेळ बघतो
11 is too early
11 baje mushkil
11 I am busy
11 may be
4 pm is hard
Friday is packed
Friday I am out of town
Tomorrow is a bit tight
I need time. Tomorrow at 5
Give me time, tomorrow at 5
Wait. Tomorrow at 5
My wife will decide, tomorrow at 5
Husband ko puchna hai, kal 5 baje
Somebody else also calls me tomorrow at 5
Your colleague said tomorrow at 5
You said tomorrow at 5
I could come tomorrow at 5
I may come tomorrow at 5
Ideally tomorrow at 5
Earliest tomorrow at 5
Tomorrow at 5 or so, we will see
Tomorrow around 5 God willing
Inshallah tomorrow at 5
Provisionally tomorrow at 5
tomorrow 5 pm, will let you know
Call my wife tomorrow at 5
Is the office open tomorrow at 5?
tomorrow at 5 our shop is closed
Take tomorrow 5 as backup
Tomorrow at 5 I want to call my brother
I want to call tomorrow at 5
call tomorrow at 5 if possible
Don't fix tomorrow at 5
Tomorrow at 5 is taken
Tomorrow at 5 is full
Why tomorrow at 5?
Tomorrow at 5 again?
I am on call tomorrow at 5
I'm on a call tomorrow at 5
call is at 5 tomorrow
kal 5 baje visit hai
kal 5 baje demo hai
kal 5 baje office aana hai
kal 5 baje ghar aata hoon
main kal 5 baje site pe hoon
I am in the office tomorrow at 5
I am with my family tomorrow at 5
I am at the site tomorrow at 5
tomorrow 5 I will work
tomorrow at 5 I work
I can work tomorrow at 5
I will see tomorrow at 5
I'll see, tomorrow at 5
Will see. Tomorrow at 5
Let's see tomorrow at 5
We shall see, tomorrow at 5
tomorrow at 5 may be
may be tomorrow at 5
tomorrow 5 may be ok
Can I confirm tomorrow at 5?
I want to confirm tomorrow at 5
kal 5 baje confirm karta hoon
kal 5 baje confirm karte hai
I need time tomorrow at 5
kal 5 baje time chahiye
time chahiye, kal 5 baje
I'll take time, tomorrow at 5
free ho to call karo kal 5 baje
free hu toh kal 5 baje call karna
कल 5 बजे फ्री हूं तो कॉल करना
call you tomorrow at 5
Will call tomorrow at 5
Will call you tomorrow at 5
I shall call tomorrow at 5
I would like to call you tomorrow at 5
Can I call tomorrow at 5?
main kal 5 baje call kar lu?
mi udya 5 vajta call karto
मैं कल 5 बजे कॉल करता हूं
कल 5 बजे मुझे कॉल करना है
मी उद्या ५ वाजता कॉल करतो
उद्या ५ वाजता भेट आहे
उद्या ५ वाजता कॉल आहे
कल 5 बजे कॉल है
what is tomorrow at 5?
kya hai kal 5 baje
kal 5 baje kya hai
Friday 11 or Saturday 11
tomorrow at 5 or 6
tomorrow between 5 and 6
tomorrow by 5
tomorrow till 5
tomorrow after 5
tomorrow at 5 then I have to leave
~tomorrow at 5~
tomorrow at 5 😅
tomorrow at 5 🙈
ok but tomorrow at 5 my kids come home
Is the first one good? I am not sure
yes but not Friday 11
ok ok tomorrow 5 will try
the first or the second
first tell me the fees, tomorrow at 5
Tell me the price first. If ok, call me tomorrow at 5
Price kam karo, kal 5 baje call karo
Tomorrow at 5 only if the price is ok
Which time is better for you? Tomorrow at 5?
Tomorrow at 5 is my call with another company
Tomorrow 5 I meet your competitor
Tomorrow at 5, my husband will call you
Tomorrow at 5 my husband can come
Please ask your manager. Tomorrow at 5
Tomorrow at 5 kar sakte the
kal 5 baje aana mushkil
kal 5 baje aana padega kya
kal 5 baje aana zaroori hai kya
second one last week was good
I liked the second one last time
kal 5 baje baat nahi ho sakti
kal 5 baje baat hui thi
Sorry, tomorrow at 5
Oops tomorrow at 5
Same as before tomorrow at 5
Change it to tomorrow at 5
Cancel. Tomorrow at 5
Not today, tomorrow at 5
Tomorrow at 5 - tentative
Tomorrow at 5 (tentative)
Tomorrow at 5 *if free*
Tomorrow at 5 TBC
Tomorrow at 5 tbd
Tomorrow at 5 hmm
Umm tomorrow at 5
Tomorrow at 5... let me see
"""
COMING = re.compile(
    r"\b(?:visit|come|coming|be there|meet|milte|aa (?:jayenge|jaunga|sakta)|aata|aaunga|aayenge|"
    r"yeto|yeu|yein|yenar|bhetu)\b|flat dekhna|मिलते|आ जाऊंगा|आऊंगा|आएंगे|येतो|येऊ|येणार|भेटू"
)
PLAIN = [(said, at) for at, lines in BOOKED.items() for said in lines.strip().splitlines()]
OPEN = LEFT_TO_A_PERSON.strip().splitlines()
KINDS = ((PROPERTY, "visit", "property"), (SOLAR, "call", "agency"), (TOPPERS, "demo", "coaching"))


def _chats(*said: str, kinds: int = 2) -> list[Chat]:
    """The same words behind an offer of ours, behind our question for a time, as the first words
    of a chat, and where that very time stands already; for a visit, a call and a demo."""
    out = []
    for business, what, trade in KINDS[:kinds]:
        theirs = [prompt.Turn("in", one) for one in said]
        offer: Any = Chat(business, what, trade)  # type: ignore[arg-type]
        times = offer.ready_times()
        offer.offered = (closing.Offered(what, times),)  # type: ignore[arg-type]
        ours = closing.offer_words(what, times, "yes")  # type: ignore[arg-type]
        offer.turns = [prompt.Turn("in", "Hi"), prompt.Turn("out", ours), *theirs]
        asked: Any = Chat(business, what, trade)  # type: ignore[arg-type]
        when_ = prompt.Turn("out", "When may we call you?")
        asked.turns = [prompt.Turn("in", "Hi"), when_, *theirs]
        fresh: Any = Chat(business, what, trade, turns=theirs)  # type: ignore[arg-type]
        named = next((at for one in said if (at := when.clear(one, THURSDAY))), times[1])
        set_: Any = Chat(business, what, trade, turns=list(asked.turns))  # type: ignore[arg-type]
        set_.planned = (what, named)
        out += [offer, asked, fresh, set_]
    return out


def _answers(chat: Chat) -> list[service.Outcome]:
    """What comes of it, also with a model that offers a time or claims one."""
    ready, out = chat.ready(), []
    for step, words in (("offer", "Sure."), ("none", "Done, it is booked.")):
        fake = ScriptedModel({"handoff": False, "reason": "ok", "reply": words, "step": step})
        out.append(asyncio.run(service.think(fake, ready)))
    return [*out, service.company_used_up(ready)]


def _books(out: service.Outcome) -> bool:
    return (out.step is not None and out.step.does == "book") or "Done" in (out.draft or "")


def test_the_tables_are_long_enough() -> None:
    assert len(PLAIN) >= 100 and len(OPEN) >= 100
    assert len({said for said, _ in PLAIN}) == len(PLAIN) and len(set(OPEN)) == len(OPEN)


@pytest.mark.parametrize(("said", "at"), PLAIN)
def test_a_plain_time_is_booked(said: str, at: str) -> None:
    for chat in _chats(said, kinds=3)[::4]:
        out = service.decide(chat.ready()) or _answers(chat)[0]
        if chat.what == "call" and COMING.search(said):
            assert (out.reason, out.step) == ("time", None)  # they come, and we offered a call
            continue
        assert out.step is not None and out.step.does == "book", (chat.what, out)
        assert [local(one) for one in out.step.times] == [at]


@pytest.mark.parametrize("said", OPEN)
def test_a_time_with_a_doubt_beside_it_is_never_booked(said: str) -> None:
    for chat in _chats(said):
        assert not any(map(_books, _answers(chat))), chat.what
        assert not service.still_plain(chat.ready())


@pytest.mark.parametrize(
    "doubt",
    [
        *("Not sure yet", "Let me check", "Dekhta hoon", "baghto", "देखता हूं", "बघतो", "Hopefully"),
        *("I have to ask my husband", "pati se puchna hai", "नवऱ्याला विचारते", "It is difficult"),
        *("mushkil hai", "kathin aahe", "मुश्किल है", "कठीण आहे", "If I get leave", "🤔", "hmm"),
    ],
)
@pytest.mark.parametrize("time", ["Friday 11", "kal 11 baje", "उद्या ११ वाजता", "second one"])
def test_a_doubt_in_the_message_beside_it_counts_too(doubt: str, time: str) -> None:
    for said in ((doubt, time), (time, doubt)):
        for chat in _chats(*said, kinds=1)[:2]:
            assert not any(map(_books, _answers(chat))), (said, chat.what)


@pytest.mark.parametrize(
    "said",
    [
        ("Thursday 4 is good, Friday 11 is better",),
        ("I prefer Saturday to Friday 11",),
        ("Friday 11 and Saturday 12",),
        ("tomorrow at 11 is good, 12 is better",),
        ("the first, Friday 11",),
        ("Friday 11", "Saturday"),
        ("Friday 11", "Saturday 11"),
        ("Friday 11", "4 pm"),
        ("kal 11 baje", "parso 11 baje"),
        ("first one", "second one"),
        ("last one", "Thursday 4"),
    ],
)
def test_of_two_times_a_person_asks_which(said: tuple[str, ...]) -> None:
    for chat in _chats(*said, kinds=3):
        assert not any(map(_books, _answers(chat))), chat.what
        assert not service.still_plain(chat.ready())


def test_one_time_said_twice_is_one() -> None:
    for said in (("Friday", "11 am"), ("Friday 11", "Friday at 11 am please"), ("Friday 11", "ok")):
        assert _books(_answers(_chats(*said)[1])[0]), said
    for one in ("Friday 11 (Friday 13 March)", "tomorrow morning at 11", "Friday 11, 2 BHK price?"):
        assert _books(_answers(_chats(one)[0])[0]), one


SURVEY = (SOLAR, "survey", "solar")
# One of ours goes to them, they come to us, or it may be either.
WE_COME = """
aap aao kal 11 baje
aap kal 11 baje aa jaiye
kal 11 baje aa jaiye
kal 11 baje aana
you come tomorrow at 11
Please come tomorrow at 11
Can someone come tomorrow at 11?
Are you coming tomorrow at 11?
You can visit tomorrow at 11
aap kal 11 baje visit kar lo
tumhi udya 11 vajta yeu shakta ka
tumhi udya 11 vajta yenar ka
आप कल 11 बजे आइए
कल 11 बजे आ जाओ
तुम्ही उद्या 11 वाजता येणार का
"""
THEY_COME = """
I will come tomorrow at 11
We are coming tomorrow at 11
Can I visit tomorrow at 11?
I'll be there tomorrow at 11
main kal 11 baje aata hoon
kal 11 baje hum aa jayenge
hum kal 11 baje aa sakte hain
kal 11 baje aana hai
mi udya 11 vajta yeto
aamhi udya 11 vajta yeu shakto
मैं कल 11 बजे आऊंगा
उद्या 11 वाजता येतो
"""
EITHER = """
kal 11 baje aa sakte hain?
कल 11 बजे आ सकते हैं
"""


# "Are you coming?" asks us; the lines under it are their own way to us, as before.
ARE_YOU_COMING = """
kal 11 baje aa rahe ho
kal 11 baje aa rahe ho kya
kya kal 11 baje aa rahe ho
kal 11 baje aa rahe hain kya
kal 11 baje aa rahe hain?
kal 11 baje aayenge aap
aayenge aap kal 11 baje
kal 11 baje aayenge kya
kal 11 baje aayenge?
kya kal 11 baje aayenge
kal 11 baje aane wale ho
udya 11 vajta yenar ka
udya 11 vajta yenar aahat ka
udya 11 vajta yetay ka
udya 11 vajta yenar?
कल 11 बजे आ रहे हो क्या
क्या कल 11 बजे आ रहे हैं
कल 11 बजे आएंगे आप
कल 11 बजे आएंगे क्या
उद्या 11 वाजता येणार का
उद्या 11 वाजता येणार आहात का
उद्या 11 वाजता येताय का
"""
ON_OUR_WAY = """
kal 11 baje aata hoon
udya 11 la yeto
kal 11 baje aa rahe hai
hum kal 11 baje aa rahe hain
main kal 11 baje aa rahi hu
kal 11 baje aayenge
hum kal 11 baje aayenge, theek hai?
kal 11 baje aayenge ok?
kal 11 baje aau kya
udya 11 la yenar
udya 11 la yenar aahot
udya 11 la yenar, chalel ka?
udya 11 vajta yeto ka
हम कल 11 बजे आ रहे हैं
कल 11 बजे आएंगे
उद्या 11 वाजता येणार
उद्या 11 वाजता येऊ का
"""
CALL_AND_VISIT = """
call Friday 11 then visit
visit Friday 11 then call
Friday 11 call, then visit
kal 11 baje call karo phir visit
udya 11 la call kara mag visit
"""


def test_a_question_whether_we_come_books_no_visit_at_our_place() -> None:
    for said in ARE_YOU_COMING.strip().splitlines():
        assert closing.asks_if_we_come(said), said
        for kind in KINDS[:2]:
            assert not any(map(_books, _of(kind, said))), (said, kind[1])
    for said in ON_OUR_WAY.strip().splitlines():
        assert not closing.asks_if_we_come(said), said
        assert all(map(_books, _of(KINDS[0], said))), said


def test_a_call_and_a_visit_in_one_is_a_persons() -> None:
    for said in CALL_AND_VISIT.strip().splitlines():
        assert closing.two_wishes(said), said
        for kind in (*KINDS, SURVEY):
            assert not any(map(_books, _of(kind, said))), (said, kind[1])
    for said in (
        "Call me Friday 11",
        "visit Friday 11",
        "Call me Friday 11 am, I will visit later",
    ):
        assert not closing.two_wishes(said), said


def _of(kind: Any, said: str) -> list[service.Outcome]:
    """In answer to our offer of this step, and to our question for a time."""
    business, what, trade = kind
    offer = Chat(business, what, trade)
    offer.offered = (closing.Offered(what, offer.ready_times()),)
    ours = closing.offer_words(what, offer.ready_times(), "yes")
    out = []
    for words in (ours, "Which day and what time suit you?"):
        offer.turns = [prompt.Turn("in", "Hi"), prompt.Turn("out", words), prompt.Turn("in", said)]
        out.append(_answers(offer)[0])
    return out


def test_only_the_step_the_company_has_is_booked() -> None:
    """ "Can someone come tomorrow?" is a survey, and no visit at our place."""
    for lines, right in ((WE_COME, SURVEY), (THEY_COME, KINDS[0]), (EITHER, None)):
        for said in lines.strip().splitlines():
            for kind in (KINDS[0], KINDS[1], SURVEY):
                steps = [out.step.what for out in _of(kind, said) if _books(out) and out.step]
                want = [kind[1]] if kind == right else []
                assert sorted(set(steps)) == want, (said, kind[1], steps)


@pytest.mark.parametrize(
    "said",
    [
        *(("Yeah right Friday 11",), ("Yeah right, Friday 11",), ("Yeah, right. Friday 11",)),
        *(("Friday 11 is the last date",), ("Friday 11 last date",), ("last day Friday 11",)),
        *(("I'm done Friday 11",), ("I am done. Friday 11",), ("Friday 11", "I'm done")),
        *(("Will I be free tomorrow at 11?",), ("Am I free tomorrow at 11?",)),
        *(("You want me tomorrow at 11?",), ("Friday 11", "ek minute"), ("ek min", "Friday 11")),
        *(("Friday 11", "1 min"), ("Friday 11", "एक मिनट"), ("Friday 11, ek minute",)),
        *(("survey ki kal 11 baje",), ("kal 11 baje survey hai",)),
    ],
)
def test_plain_words_that_say_something_else_together(said: tuple[str, ...]) -> None:
    for chat in _chats(*said, kinds=3):
        assert not any(map(_books, _answers(chat))), chat.what
        assert not service.still_plain(chat.ready())


def test_their_plain_words_for_a_survey_and_a_visit() -> None:
    for lines, right in (
        ("survey tomorrow at 11 please\nPlease book a survey for tomorrow at 11", SURVEY),
        ("main kal 11 baje visit karunga\nmai kal 11 baje visit karunga", KINDS[0]),
        ("hum kal 11 baje visit karenge\nमैं कल 11 बजे विजिट करूंगा", KINDS[0]),
    ):
        for said in lines.splitlines():
            for kind in (KINDS[0], KINDS[1], SURVEY):
                steps = {out.step.what for out in _of(kind, said) if _books(out) and out.step}
                assert steps == ({kind[1]} if kind == right else set()), (said, kind[1])
    for said in ("Yes right, Friday 11", "Friday 11 done", "Friday 11 is right", "last one"):
        out = service.decide(_chats(said)[0].ready())
        assert out is not None and out.step is not None and out.step.does == "book", said


def test_a_call_they_ask_for_is_a_call_whatever_we_offered() -> None:
    for said in ("Call me tomorrow at 11", "kal 11 baje call kar lena", "उद्या 11 वाजता कॉल करा"):
        for kind in (*KINDS, SURVEY):
            out = _of(kind, said)[0]
            assert out.step is not None and out.step.what == "call", (said, kind[1])
            assert [local(at) for at in out.step.times] == ["Fri 13 Mar 11:00"]


def test_who_comes_counts_from_the_message_before_as_well() -> None:
    chat = Chat(PROPERTY, "visit", "property")
    for asks, booked in (("Can someone come to us?", False), ("Can we come and see it?", True)):
        chat.turns = [prompt.Turn("in", asks), prompt.Turn("out", "When can you come and see it?")]
        chat.turns.append(prompt.Turn("in", "tomorrow at 11"))
        assert _books(_answers(chat)[0]) is booked, asks


@pytest.mark.parametrize(
    "said",
    [
        *(
            "last Friday 11",
            "last thursday 4 pm visit",
            "last week Friday 11",
            "previous Friday 11",
        ),
        *("kal 11 baje visit ki", "kal 11 baje visit ki thi", "pichle shukrawar 11 baje"),
        *("कल 11 बजे विजिट की", "पिछले शुक्रवार 11 बजे", "gelya shukravari 11 vajta"),
        *("I visit a flat tomorrow at 11", "We see a flat tomorrow at 11"),
        *("I am visiting a site tomorrow at 11", "main kal 11 baje ek flat dekhne aa raha hu"),
    ],
)
def test_what_was_or_is_their_own_plan_is_not_booked(said: str) -> None:
    for chat in _chats(said, kinds=3):
        assert not any(map(_books, _answers(chat))), chat.what


@pytest.mark.parametrize(
    "face",
    [
        *(
            ":(",
            ":-(",
            ":((",
            ":'(",
            ":\u2019(",
            ":/",
            ":-/",
            ":\\",
            ":|",
            ":[",
            "=(",
            "=/",
            ";(",
            "):",
        ),
        *(
            ">:(",
            "</3",
            "-_-",
            "._.",
            "T_T",
            "T.T",
            "-.-",
            "!_!",
            ":S",
            ":o",
            "D:",
            "(:",
            "\U0001f615",
        ),
    ],
)
def test_a_face_of_signs_counts_like_a_picture(face: str) -> None:
    for said in (f"Friday 11 {face}", f"{face} Friday 11", f"Friday 11 am{face}"):
        for chat in _chats(said):
            assert not any(map(_books, _answers(chat))), (said, chat.what)


@pytest.mark.parametrize(
    "said",
    [
        *("Friday 11 is convenient", "2nd one is fine", "the 2nd is fine", "2nd option please"),
        *(
            "Friday 11 :)",
            "Friday 11 am :-)",
            "OK :) Friday 11",
            "Friday 11...",
            "Friday 11 (please)",
        ),
        *("Friday 11 ;)", "Great.Thanks, Friday 11", "kal 11 baje phone kar lena"),
    ],
)
def test_more_that_is_plain_after_our_offer(said: str) -> None:
    out = service.decide(_chats(said)[0].ready())
    assert out is not None and out.step is not None and out.step.does == "book"
    assert [local(at) for at in out.step.times] == ["Fri 13 Mar 11:00"]


def test_the_second_of_a_month_may_be_the_first_time_we_offered() -> None:
    first, second = (datetime(2026, 4, day, 5, 30, tzinfo=UTC) for day in (2, 3))
    now = first - timedelta(days=1)
    assert closing.pick("2nd one is fine", (first, second), now) == closing.Pick()
    later = (second, second + timedelta(days=1))
    assert closing.pick("2nd one is fine", later, now) == closing.Pick(at=later[1])


def test_a_refused_time_after_our_offer_goes_to_a_person_and_is_no_wish() -> None:
    for said in ("Friday 11 is difficult", "kal 11 baje mushkil hai", "उद्या ११ वाजता कठीण आहे"):
        for chat in _chats(said)[::4]:
            out = service.decide(chat.ready())
            assert out is not None and (out.outcome, out.reason) == ("handoff", "time")
            assert out.draft is None and out.step is None  # they hear no "Done"
        heard = when.hear(said, THURSDAY)
        assert heard.asked is None and heard.unsuited is not None
        assert local(heard.unsuited.at) == "Fri 13 Mar 11:00"


def test_a_button_is_a_yes_and_every_channel_reads_the_same() -> None:
    for channel in ("whatsapp", "instagram", "messenger"):
        offer = _chats("Friday 11 is difficult")[0]
        ready = replace(offer.ready(), channel=channel)
        out = service.decide(ready)
        assert out is not None and (out.reason, out.step) == ("time", None)
        assert not service.still_plain(ready)
        offer.tapped = offer.offered[0].times[1]
        out = service.decide(replace(offer.ready(), channel=channel))
        assert out is not None and out.step is not None and out.step.does == "book"
        assert service.still_plain(offer.ready())


def test_the_day_in_the_message_before_must_be_plain_as_well() -> None:
    for day, booked in (("On Monday 16 March", True), ("On Monday 16 March, not sure", False)):
        chat = Chat(PROPERTY, "visit", "property")
        chat.turns = [prompt.Turn("in", day), prompt.Turn("out", "Good. At what hour?")]
        chat.turns.append(prompt.Turn("in", "call me at 12 noon"))
        assert _books(_answers(chat)[0]) is booked, day


def test_a_word_nobody_knows_is_no_yes() -> None:
    assert plain_time.settles(["Friday 11 works"])
    assert not plain_time.settles(["Friday 11 zorble"])
    assert not plain_time.settles(["Friday 11 works", "zorble"])
    assert plain_time.settles(["the second one"], offered=True)
    assert not plain_time.settles(["the second one"])
