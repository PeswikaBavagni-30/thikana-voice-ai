/**
 * Spoken lines for the hands-free call flow in 11 Indian languages, plus
 * first-aid guidance spoken on urgent calls while the pin is located.
 *
 * Telugu/Hindi lines are romanized (as before); the other languages use native
 * script so Indic TTS voices pronounce them correctly.
 *
 * SAFETY NOTE: The `confirmed` lines were removed in Milestone 1.
 * Use `locationNotedLine()` for the telephony flow (caller acknowledged,
 * awaiting dispatcher review) and `dispatcherConfirmedLine()` for the browser
 * flow only (dispatcher has explicitly clicked Confirm in the UI).
 * Neither line claims that an ambulance has been dispatched.
 */

export const LANGS = [
  { code: 'hi-IN', reviewed: true, label: 'Hindi', example: 'highway pe doosre petrol pump ke baad school ke paas' },
  { code: 'te-IN', reviewed: true, label: 'Telugu', example: 'second petrol bunk tarvata school pakkana' },
  { code: 'ta-IN', label: 'Tamil', example: 'இரண்டாவது பெட்ரோல் பங்க் தாண்டி பள்ளிக்கு அருகில்' },
  { code: 'kn-IN', label: 'Kannada', example: 'ಎರಡನೇ ಪೆಟ್ರೋಲ್ ಬಂಕ್ ನಂತರ ಶಾಲೆಯ ಹತ್ತಿರ' },
  { code: 'ml-IN', label: 'Malayalam', example: 'രണ്ടാമത്തെ പെട്രോൾ പമ്പ് കഴിഞ്ഞ് സ്കൂളിന്റെ അടുത്ത്' },
  { code: 'mr-IN', label: 'Marathi', example: 'दुसरा पेट्रोल पंप नंतर शाळा जवळ' },
  { code: 'bn-IN', label: 'Bengali', example: 'দ্বিতীয় পেট্রোল পাম্প পরে স্কুলের কাছে' },
  { code: 'gu-IN', label: 'Gujarati', example: 'બીજો પેટ્રોલ પંપ પછી શાળા પાસે' },
  { code: 'pa-IN', label: 'Punjabi', example: 'ਦੂਜਾ ਪੈਟਰੋਲ ਪੰਪ ਤੋਂ ਬਾਅਦ ਸਕੂਲ ਦੇ ਕੋਲ' },
  { code: 'or-IN', label: 'Odia', example: 'ଦ୍ୱିତୀୟ ପେଟ୍ରୋଲ ପମ୍ପ ପରେ ସ୍କୁଲ ପାଖରେ' },
  { code: 'en-IN', reviewed: true, label: 'English', example: 'second petrol pump after the toll, near the school' },
];

const LINES = {
  arranging: {
    'hi-IN': 'Dhanyavaad. Madad bheji ja rahi hai. Line par bane rahiye.',
    'te-IN': 'Dhanyavaadalu. Sahayam pamputunnamu. Line lo undandi.',
    'ta-IN': 'நன்றி. உதவி ஏற்பாடு செய்யப்படுகிறது. லைனில் இருங்கள்.',
    'kn-IN': 'ಧನ್ಯವಾದಗಳು. ಸಹಾಯ ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ. ಲೈನ್‌ನಲ್ಲಿ ಇರಿ.',
    'en-IN': 'Thank you. Help is being arranged. Please stay on the line.',
  },
  greeting: {
    'hi-IN': 'Namaste, emergency line. Aap kahan hain? Paas ka koi landmark bataiye.',
    'te-IN': 'Namaskaram, emergency line. Meeru ekkada unnaru? Daggaralo unna landmark cheppandi.',
    'ta-IN': 'வணக்கம், அவசர உதவி. நீங்கள் எங்கே இருக்கிறீர்கள்? அருகில் உள்ள அடையாளம் சொல்லுங்கள்.',
    'kn-IN': 'ನಮಸ್ಕಾರ, ತುರ್ತು ಸೇವೆ. ನೀವು ಎಲ್ಲಿದ್ದೀರಿ? ಹತ್ತಿರದ ಗುರುತು ಹೇಳಿ.',
    'ml-IN': 'നമസ്കാരം, അടിയന്തര സേവനം. നിങ്ങൾ എവിടെയാണ്? അടുത്തുള്ള ഒരു അടയാളം പറയൂ.',
    'mr-IN': 'नमस्कार, आपत्कालीन सेवा. तुम्ही कुठे आहात? जवळची एखादी खूण सांगा.',
    'bn-IN': 'নমস্কার, জরুরি পরিষেবা। আপনি কোথায় আছেন? কাছের কোনো চিহ্ন বলুন।',
    'gu-IN': 'નમસ્તે, ઇમરજન્સી સેવા. તમે ક્યાં છો? નજીકનું કોઈ નિશાન જણાવો.',
    'pa-IN': 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ, ਐਮਰਜੈਂਸੀ ਸੇਵਾ। ਤੁਸੀਂ ਕਿੱਥੇ ਹੋ? ਨੇੜੇ ਦੀ ਕੋਈ ਨਿਸ਼ਾਨੀ ਦੱਸੋ।',
    'or-IN': 'ନମସ୍କାର, ଜରୁରୀ ସେବା। ଆପଣ କେଉଁଠି ଅଛନ୍ତି? ପାଖରେ ଥିବା କୌଣସି ଚିହ୍ନ କୁହନ୍ତୁ।',
    'en-IN': 'Namaste, welcome to emergency line. Where are you? Tell me a landmark near you.',
  },
  confirm: {
    'hi-IN': 'Landmark mila: {name} ke paas. Kya yeh aapke paas hai? Haan ya nahi boliye.',
    'te-IN': 'Landmark dorikindi: {name} daggara. Idi mee daggaralo unda? Avunu leda kaadu cheppandi.',
    'ta-IN': 'இடம் கிடைத்தது: {name} அருகில். உறுதி செய்யலாமா? ஆமாம் அல்லது இல்லை சொல்லுங்கள்.',
    'kn-IN': 'ಸ್ಥಳ ಸಿಕ್ಕಿದೆ: {name} ಹತ್ತಿರ. ಖಚಿತಪಡಿಸಲೇ? ಹೌದು ಅಥವಾ ಇಲ್ಲ ಹೇಳಿ.',
    'ml-IN': 'സ്ഥലം കണ്ടെത്തി: {name} അടുത്ത്. ഉറപ്പിക്കട്ടെ? അതെ അല്ലെങ്കിൽ ഇല്ല എന്ന് പറയൂ.',
    'mr-IN': 'ठिकाण सापडले: {name} जवळ. निश्चित करू का? हो किंवा नाही सांगा.',
    'bn-IN': 'জায়গা পাওয়া গেছে: {name} এর কাছে। নিশ্চিত করব? হ্যাঁ বা না বলুন।',
    'gu-IN': 'સ્થળ મળ્યું: {name} પાસે. પુષ્ટિ કરું? હા કે ના કહો.',
    'pa-IN': 'ਥਾਂ ਮਿਲ ਗਈ: {name} ਦੇ ਕੋਲ। ਪੱਕਾ ਕਰਾਂ? ਹਾਂ ਜਾਂ ਨਹੀਂ ਕਹੋ।',
    'or-IN': 'ସ୍ଥାନ ମିଳିଲା: {name} ପାଖରେ। ନିଶ୍ଚିତ କରିବି? ହଁ କିମ୍ବା ନା କୁହନ୍ତୁ।',
    'en-IN': 'Landmark matched near {name}. Is that right? Say yes or no.',
  },
  // locationNoted: spoken to caller on telephony path after they acknowledge the
  // read-back. Does NOT claim dispatch. Dispatcher must separately confirm.
  locationNoted: {
    'hi-IN': 'Aapki location note kar li gayi. Dispatcher confirm kar raha hai. Line par bane rahiye.',
    'te-IN': 'Meeru cheppina location note chesamu. Dispatcher confirm chestunnaru. Line lo undandi.',
    'ta-IN': 'உங்கள் இருப்பிடம் பதிவாகியது. டிஸ்பேட்சர் உறுதி செய்கிறார். லைனில் இருங்கள்.',
    'kn-IN': 'ನಿಮ್ಮ ಸ್ಥಳ ನೋಂದಾಯಿಸಲಾಗಿದೆ. ಡಿಸ್ಪ್ಯಾಚರ್ ಖಚಿತಪಡಿಸುತ್ತಿದ್ದಾರೆ. ಲೈನ್‌ನಲ್ಲಿ ಇರಿ.',
    'ml-IN': 'നിങ്ങളുടെ സ്ഥലം രേഖപ്പെടുത്തി. ഡിസ്പാച്ചർ ഉറപ്പിക്കുന്നു. ലൈനിൽ തുടരൂ.',
    'mr-IN': 'तुमची जागा नोंद केली. डिस्पॅचर पुष्टी करत आहे. लाइनवर रहा.',
    'bn-IN': 'আপনার অবস্থান নোট করা হয়েছে। ডিসপ্যাচার নিশ্চিত করছেন। লাইনে থাকুন।',
    'gu-IN': 'તમારું સ્થળ નોંધ્યું. ડિસ્પૅચર પુષ્ટિ કરી રહ્યા છે. લાઇન પર રહો.',
    'pa-IN': 'ਤੁਹਾਡੀ ਜਗ੍ਹਾ ਨੋਟ ਕਰ ਲਈ ਗਈ। ਡਿਸਪੈਚਰ ਪੁਸ਼ਟੀ ਕਰ ਰਿਹਾ ਹੈ। ਲਾਈਨ ਤੇ ਰਹੋ।',
    'or-IN': 'ଆପଣଙ୍କ ସ୍ଥାନ ନୋଟ୍ ହୋଇଛି। ଡିସ୍ପ୍ୟାଚର ନିଶ୍ଚିତ କରୁଛନ୍ତି। ଲାଇନ୍‌ରେ ରୁହନ୍ତୁ।',
    'en-IN': 'Your location has been noted. A dispatcher is confirming. Please stay on the line.',
  },
  // dispatcherHandoff: spoken when the call is handed to a human dispatcher WITHOUT a
  // resolved location (clarification exhausted / turn limit). Must not claim a location.
  dispatcherHandoff: {
    'hi-IN': 'Hum aapki location abhi pakki nahi kar paaye. Ek dispatcher aapse turant baat karega. Line par bane rahiye.',
    'te-IN': 'Mee location inka kachitanga teliyaledu. Oka dispatcher ventane meetho matladutaru. Line lo undandi.',
    'ta-IN': 'உங்கள் இருப்பிடத்தை இன்னும் உறுதி செய்ய முடியவில்லை. ஒரு டிஸ்பேட்சர் உடனே உங்களிடம் பேசுவார். லைனில் இருங்கள்.',
    'kn-IN': 'ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಇನ್ನೂ ಖಚಿತಪಡಿಸಲು ಆಗಿಲ್ಲ. ಒಬ್ಬ ಡಿಸ್ಪ್ಯಾಚರ್ ತಕ್ಷಣ ನಿಮ್ಮೊಂದಿಗೆ ಮಾತನಾಡುತ್ತಾರೆ. ಲೈನ್‌ನಲ್ಲಿ ಇರಿ.',
    'en-IN': 'We could not confirm your location yet. A dispatcher will speak to you right away. Please stay on the line.',
  },
  // dispatcherConfirmed: spoken in the browser flow only, when the dispatcher
  // has explicitly clicked the Confirm button. Does NOT claim dispatch.
  dispatcherConfirmed: {
    'hi-IN': 'Location confirm ho gayi. Dispatcher ne pin lock kiya hai.',
    'te-IN': 'Location confirm chesamu. Dispatcher pin lock chesaru.',
    'ta-IN': 'இடம் உறுதி செய்யப்பட்டது. டிஸ்பேட்சர் பின் லாக் செய்தார்.',
    'kn-IN': 'ಸ್ಥಳ ಖಚಿತಪಡಿಸಲಾಗಿದೆ. ಡಿಸ್ಪ್ಯಾಚರ್ ಪಿನ್ ಲಾಕ್ ಮಾಡಿದ್ದಾರೆ.',
    'ml-IN': 'സ്ഥലം ഉറപ്പിച്ചു. ഡിസ്പാച്ചർ പിൻ ലോക്ക് ചെയ്തു.',
    'mr-IN': 'ठिकाण निश्चित झाले. डिस्पॅचरने पिन लॉक केले.',
    'bn-IN': 'জায়গা নিশ্চিত হয়েছে। ডিসপ্যাচার পিন লক করেছেন।',
    'gu-IN': 'સ્થળ નિશ્ચિત થઈ ગયું. ડિસ્પૅચરે પિન લૉક કર્યો.',
    'pa-IN': 'ਥਾਂ ਪੱਕੀ ਹੋ ਗਈ। ਡਿਸਪੈਚਰ ਨੇ ਪਿੰਨ ਲਾਕ ਕੀਤਾ।',
    'or-IN': 'ସ୍ଥାନ ନିଶ୍ଚିତ ହୋଇଛି। ଡିସ୍ପ୍ୟାଚର ପିନ ଲକ୍ କରିଛନ୍ତି।',
    'en-IN': 'Location confirmed by dispatcher. Pin locked.',
  },
  // whichRoad: asked when Thikana cannot tell which highway/area the caller is on.
  whichRoad: {
    'hi-IN': 'Aap kaunse highway ya shehar ke paas hain?',
    'te-IN': 'Meeru e highway leda e ooru daggara unnaru?',
    'ta-IN': 'நீங்கள் எந்த நெடுஞ்சாலை அல்லது ஊருக்கு அருகில் இருக்கிறீர்கள்?',
    'kn-IN': 'ನೀವು ಯಾವ ಹೆದ್ದಾರಿ ಅಥವಾ ಊರಿನ ಹತ್ತಿರ ಇದ್ದೀರಿ?',
    'en-IN': 'Which highway or town are you near?',
  },
  another: {
    'hi-IN': 'Paas ka koi aur landmark bataiye.',
    'te-IN': 'Daggaralo inkoka landmark cheppandi.',
    'ta-IN': 'அருகில் வேறு ஒரு அடையாளம் சொல்லுங்கள்.',
    'kn-IN': 'ಹತ್ತಿರದ ಇನ್ನೊಂದು ಗುರುತು ಹೇಳಿ.',
    'ml-IN': 'അടുത്തുള്ള മറ്റൊരു അടയാളം പറയൂ.',
    'mr-IN': 'जवळची दुसरी खूण सांगा.',
    'bn-IN': 'কাছের আরেকটি চিহ্ন বলুন।',
    'gu-IN': 'નજીકનું બીજું નિશાન જણાવો.',
    'pa-IN': 'ਨੇੜੇ ਦੀ ਕੋਈ ਹੋਰ ਨਿਸ਼ਾਨੀ ਦੱਸੋ।',
    'or-IN': 'ପାଖରେ ଆଉ ଏକ ଚିହ୍ନ କୁହନ୍ତୁ।',
    'en-IN': 'Tell me another landmark nearby.',
  },
  sayYesNo: {
    'hi-IN': 'Haan ya nahi boliye.',
    'te-IN': 'Avunu leda kaadu cheppandi.',
    'ta-IN': 'ஆமாம் அல்லது இல்லை சொல்லுங்கள்.',
    'kn-IN': 'ಹೌದು ಅಥವಾ ಇಲ್ಲ ಹೇಳಿ.',
    'ml-IN': 'അതെ അല്ലെങ്കിൽ ഇല്ല എന്ന് പറയൂ.',
    'mr-IN': 'हो किंवा नाही सांगा.',
    'bn-IN': 'হ্যাঁ বা না বলুন।',
    'gu-IN': 'હા કે ના કહો.',
    'pa-IN': 'ਹਾਂ ਜਾਂ ਨਹੀਂ ਕਹੋ।',
    'or-IN': 'ହଁ କିମ୍ବା ନା କୁହନ୍ତୁ।',
    'en-IN': 'Please say yes or no.',
  },
  correct: {
    'ta-IN': 'சரியா?', 'kn-IN': 'ಸರಿನಾ?', 'ml-IN': 'ശരിയാണോ?', 'mr-IN': 'बरोबर आहे का?',
    'bn-IN': 'ঠিক আছে?', 'gu-IN': 'બરાબર છે?', 'pa-IN': 'ਠੀਕ ਹੈ?', 'or-IN': 'ଠିକ୍ ଅଛି?', 'en-IN': 'Is that correct?',
  },
};

export function line(key, lang) {
  const table = LINES[key] || {};
  return table[lang] || table['hi-IN'] || table['en-IN'] || '';
}

export const GREETING = LINES.greeting;

export function confirmPinPrompt(candidate, lang) {
  // An estimate offset from a landmark ("Just before SBI Toll Plaza") reads badly as
  // "near Just before…": in English, say the spot and the carriageway plainly.
  if (candidate?.anchorOffset && (lang === 'en-IN' || !lang)) {
    const side = candidate.carriageway ? `, on the ${candidate.carriageway} side` : '';
    return `So the accident is ${candidate.name.replace(/^./, (c) => c.toLowerCase())}${side}. Is that right? Say yes or no.`;
  }
  const pct = Math.round((candidate?.confidence || 0) * 100);
  return line('confirm', lang).replace('{name}', candidate?.name || 'location').replace('{pct}', String(pct));
}

/**
 * Spoken after the dispatcher explicitly confirms in the browser UI.
 * Does NOT claim that an ambulance has been dispatched.
 */
export function dispatcherConfirmedLine(lang) {
  return line('dispatcherConfirmed', lang);
}

/**
 * Spoken on the telephony path when the caller acknowledges their location.
 * Tells the caller their location is noted and a dispatcher is reviewing.
 * Does NOT claim that an ambulance has been dispatched.
 */
export function locationNotedLine(lang) {
  return line('locationNoted', lang);
}

/**
 * Tells the caller no location was resolved and a human dispatcher is taking over.
 * Used for needs_dispatcher outcomes; never claims a location was noted.
 */
export function dispatcherHandoffLine(lang) {
  return line('dispatcherHandoff', lang);
}

/**
 * @deprecated Use dispatcherConfirmedLine() for the browser dispatcher flow
 * or locationNotedLine() for the telephony caller flow.
 * Kept for backwards compatibility only — will be removed in a future milestone.
 */
export function confirmedLine(lang) {
  return dispatcherConfirmedLine(lang);
}

export const FIRST_AID_ENABLED = false;

const FIRST_AID = [
  {
    match: /saans|swas|breath|oopiri|upiri|moochu|usiru|shwas|ఊపిరి|सांस|श्वास|மூச்சு|ಉಸಿರು|ശ്വാസ|শ্বাস|શ્વાસ|ਸਾਹ|ଶ୍ୱାସ/i,
    'hi-IN': 'Ghabraiye mat. Unhe seedha bithaiye, kapde dheele kariye, aur hawa aane dijiye.',
    'te-IN': 'Bhayapadakandi. Vaarini kurchobettandi, battalu vadulu cheyyandi, gaali ravvanivvandi.',
    'ta-IN': 'பயப்படாதீர்கள். அவரை நேராக உட்கார வையுங்கள், உடைகளை தளர்த்துங்கள், காற்று வர விடுங்கள்.',
    'kn-IN': 'ಗಾಬರಿ ಆಗಬೇಡಿ. ಅವರನ್ನು ನೇರವಾಗಿ ಕೂರಿಸಿ, ಬಟ್ಟೆ ಸಡಿಲ ಮಾಡಿ, ಗಾಳಿ ಬರಲು ಬಿಡಿ.',
    'ml-IN': 'പേടിക്കേണ്ട. അവരെ നേരെ ഇരുത്തുക, വസ്ത്രം അയയ്ക്കുക, കാറ്റ് കിട്ടാൻ അനുവദിക്കുക.',
    'mr-IN': 'घाबरू नका. त्यांना सरळ बसवा, कपडे सैल करा, आणि हवा येऊ द्या.',
    'bn-IN': 'ভয় পাবেন না। ওনাকে সোজা করে বসান, জামা ঢিলে করুন, বাতাস আসতে দিন।',
    'gu-IN': 'ગભરાશો નહીં. તેમને સીધા બેસાડો, કપડાં ઢીલા કરો, અને હવા આવવા દો.',
    'pa-IN': 'ਘਬਰਾਓ ਨਾ। ਉਹਨਾਂ ਨੂੰ ਸਿੱਧਾ ਬਿਠਾਓ, ਕੱਪੜੇ ਢਿੱਲੇ ਕਰੋ, ਹਵਾ ਆਉਣ ਦਿਓ।',
    'en-IN': 'Stay calm. Sit them upright, loosen tight clothing, and let fresh air in.',
  },
  {
    match: /khoon|blood|bleed|raktham|ratham|raktha|rokto|lohi|రక్తం|खून|रक्त|ரத்த|இரத்த|ರಕ್ತ|രക്ത|রক্ত|લોહી|ਖੂਨ|ରକ୍ତ/i,
    'hi-IN': 'Ghaav par saaf kapda rakh kar zor se dabaiye.',
    'te-IN': 'Gaayam meeda shubhramaina batta petti gattiga nokkandi.',
    'ta-IN': 'காயத்தின் மேல் சுத்தமான துணியை வைத்து அழுத்திப் பிடியுங்கள்.',
    'kn-IN': 'ಗಾಯದ ಮೇಲೆ ಸ್ವಚ್ಛ ಬಟ್ಟೆ ಇಟ್ಟು ಗಟ್ಟಿಯಾಗಿ ಒತ್ತಿ.',
    'ml-IN': 'മുറിവിൽ വൃത്തിയുള്ള തുണി വെച്ച് ശക്തമായി അമർത്തുക.',
    'mr-IN': 'जखमेवर स्वच्छ कापड ठेवून जोरात दाबा.',
    'bn-IN': 'ক্ষতের উপর পরিষ্কার কাপড় রেখে জোরে চেপে ধরুন।',
    'gu-IN': 'ઘા પર સ્વચ્છ કપડું રાખીને જોરથી દબાવો.',
    'pa-IN': 'ਜ਼ਖ਼ਮ ਤੇ ਸਾਫ਼ ਕੱਪੜਾ ਰੱਖ ਕੇ ਜ਼ੋਰ ਨਾਲ ਦਬਾਓ।',
    'en-IN': 'Press a clean cloth firmly on the wound.',
  },
  {
    match: /accident|takkar|palat|behosh|unconscious|spruha|vibathu|apaghat|apakad|durghot|akasmat|haadsa|बेहोश|अपघात|விபத்து|மயக்க|ಅಪಘಾತ|അപകട|দুর্ঘটনা|અકસ્માત|ਹਾਦਸਾ|స్పృహ/i,
    'hi-IN': 'Unhe hilaiye mat, jab tak khatra na ho. Saans chal rahi hai, dekhiye.',
    'te-IN': 'Pramaadam lekapothe vaarini kadhilinchakandi. Oopiri aadutundo chudandi.',
    'ta-IN': 'ஆபத்து இல்லையென்றால் அவரை நகர்த்தாதீர்கள். மூச்சு வருகிறதா என்று பாருங்கள்.',
    'kn-IN': 'ಅಪಾಯ ಇಲ್ಲದಿದ್ದರೆ ಅವರನ್ನು ಅಲುಗಾಡಿಸಬೇಡಿ. ಉಸಿರಾಡುತ್ತಿದ್ದಾರೆಯೇ ನೋಡಿ.',
    'ml-IN': 'അപകടമില്ലെങ്കിൽ അവരെ അനക്കരുത്. ശ്വാസമുണ്ടോ എന്ന് നോക്കുക.',
    'mr-IN': 'धोका नसेल तर त्यांना हलवू नका. श्वास चालू आहे का ते पहा.',
    'bn-IN': 'বিপদ না থাকলে ওনাকে নাড়াবেন না। শ্বাস চলছে কিনা দেখুন।',
    'gu-IN': 'જોખમ ન હોય તો તેમને હલાવશો નહીં. શ્વાસ ચાલે છે કે નહીં તે જુઓ.',
    'pa-IN': 'ਖ਼ਤਰਾ ਨਾ ਹੋਵੇ ਤਾਂ ਉਹਨਾਂ ਨੂੰ ਨਾ ਹਿਲਾਓ। ਦੇਖੋ ਸਾਹ ਚੱਲ ਰਿਹਾ ਹੈ।',
    'en-IN': "Don't move them unless they are in danger. Check if they are breathing.",
  },
];

/**
 * @param {string} transcript
 * @param {string} lang
 * @returns {string | null}
 */
export function firstAidLine(transcript, lang) {
  // Disabled: these lines have not been reviewed by a medical professional, and
  // unreviewed medical advice spoken to a caller is a safety risk. Set to true only
  // after a medical director signs off on the wording.
  if (!FIRST_AID_ENABLED) return null;
  const hit = FIRST_AID.find((f) => f.match.test(transcript || ''));
  if (!hit) return null;
  return hit[lang] || hit['en-IN'];
}

/**
 * Builds a link a responder can open on their phone: landmark reference pin, uncertainty, and directions.
 */
export function buildDriverLink({ origin, candidate, directions }) {
  const params = new URLSearchParams({
    driver: '1',
    lat: String(candidate.lat),
    lon: String(candidate.lon),
    name: candidate.name || '',
    d: directions || '',
    r: String(candidate.radiusMeters || ''),
    src: candidate.dataSource || 'osm',
    rel: candidate.locationContext?.relation || '',
  });
  return `${origin}/?${params.toString()}`;
}
