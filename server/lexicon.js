/**
 * Multilingual vocabulary for 11 Indian languages, merged into the parser.
 * Each language has native-script and common romanized forms (what ASR or
 * Wispr Flow produce for code-mixed speech).
 *
 * A trailing "*" marks a STEM: it matches with any suffix attached. Dravidian
 * languages glue case endings onto nouns (பள்ளிக்கு, ಶಾಲೆಯ, സ്കൂളിന്റെ), so
 * whole-word matching would miss them.
 *
 * Languages: Hindi, Telugu, English (existing) + Tamil, Kannada, Malayalam,
 * Marathi, Bengali, Gujarati, Punjabi, Odia.
 */

export const EXTRA_LANDMARKS = {
  petrol_pump: [
    // Tamil / Kannada / Malayalam / Marathi / Bengali / Gujarati / Punjabi / Odia
    'பெட்ரோல் பங்க்*', 'பெட்ரோல் பம்ப்*', 'பெட்ரோல்*',
    'ಪೆಟ್ರೋಲ್ ಬಂಕ್*', 'ಪೆಟ್ರೋಲ್ ಪಂಪ್*', 'ಪೆಟ್ರೋಲ್*',
    'പെട്രോൾ പമ്പ്*', 'പെട്രോൾ ബങ്ക്*', 'പെട്രോൾ*',
    'पेट्रोल पंप', 'पेट्रोल',
    'পেট্রোল পাম্প', 'পেট্রল পাম্প', 'পেট্রোল',
    'પેટ્રોલ પંપ', 'પેટ્રોલ',
    'ਪੈਟਰੋਲ ਪੰਪ', 'ਪੈਟਰੋਲ',
    'ପେଟ୍ରୋଲ ପମ୍ପ', 'ପେଟ୍ରୋଲ',
    'bunk*', 'pump*',
  ],
  school: [
    'பள்ளி*', 'ஸ்கூல்*', 'பாடசாலை*',
    'ಶಾಲೆ*', 'ಸ್ಕೂಲ್*',
    'സ്കൂൾ*', 'സ്കൂളി*', 'പള്ളിക്കൂട*', 'വിദ്യാലയ*',
    'शाळा', 'शाळे*', 'स्कूल',
    'স্কুল*', 'বিদ্যালয়*',
    'શાળા*', 'સ્કૂલ*', 'નિશાળ*',
    'ਸਕੂਲ*',
    'ବିଦ୍ୟାଳୟ*', 'ସ୍କୁଲ*',
    'shaale', 'shale', 'shala', 'shaala', 'pallikoodam', 'vidyalayam', 'vidyalay', 'nishal',
    'school*',
  ],
  temple: [
    'கோவில்*', 'கோயில்*',
    'ದೇವಸ್ಥಾನ*', 'ದೇವಾಲಯ*', 'ಗುಡಿ*',
    'അമ്പല*', 'ക്ഷേത്ര*',
    'देऊळ', 'देवळा*',
    'মন্দির*',
    'મંદિર*',
    'ਮੰਦਰ*', 'ਮੰਦਿਰ*',
    'ମନ୍ଦିର*',
    'kovil', 'koil', 'kovilu', 'devasthana', 'devasthanam', 'devalaya', 'ambalam', 'kshethram',
    'kshetram', 'deul', 'mondir', 'mandar', 'mandira',
    'temple*',
  ],
  hospital: [
    'ఆసుపత్రి*', 'ఆస్పత్రి*', 'దవాఖాన*', 'హాస్పిటల్*',
    'अस्पताल', 'दवाखाना', 'हॉस्पिटल',
    'மருத்துவமனை*', 'ஆஸ்பத்திரி*',
    'ಆಸ್ಪತ್ರೆ*', 'ಹಾಸ್ಪಿಟಲ್*',
    'ആശുപത്രി*', 'ഹോസ്പിറ്റൽ*',
    'হাসপাতাল*', 'হসপিটাল*',
    'દવાખાનું*', 'હોસ્પિટલ*',
    'ਹਸਪਤਾਲ*',
    'ଡାକ୍ତରଖାନା*',
    'aspatal', 'dawakhana', 'davakhana', 'asupatri', 'aasupatri', 'maruthuvamanai', 'aaspatre', 'aashupatri',
  ],
  bus_stop: [
    'బస్ స్టాప్*', 'బస్ స్టాండ్*',
    'बस स्टॉप', 'बस स्टैंड', 'बस अड्डा',
    'பேருந்து நிறுத்தம்*', 'பஸ் ஸ்டாப்*',
    'ಬಸ್ ನಿಲ್ದಾಣ*', 'ಬಸ್ ಸ್ಟಾಪ್*',
    'ബസ് സ്റ്റോപ്പ്*',
    'বাস স্টপ*',
    'બસ સ્ટોપ*',
    'ਬੱਸ ਸਟਾਪ*',
    'bus stand', 'bus station', 'bus bay',
  ],
  junction: [
    'చౌరస్తా*', 'కూడలి*', 'జంక్షన్*',
    'चौक', 'चौराहा', 'तिराहा', 'जंक्शन',
    'चौरस्ता',
    'சந்திப்பு*', 'ஜங்ஷன்*',
    'ವೃತ್ತ*', 'ಜಂಕ್ಷನ್*',
    'കവല*', 'ജംഗ്ഷൻ*',
    'মোড়*', 'জংশন*',
    'ચોક*', 'જંક્શન*',
    'ਚੌਕ*',
    'chaurasta', 'chowrasta', 'chowk', 'chouraha', 'tiraha', 'x road', 'x-road', 'crossroad', 'crossroads', 'roundabout', 'circle',
  ],
};

export const EXTRA_ORDINALS = {
  1: ['முதல்*', 'மொதல்*', 'ಮೊದಲ*', 'ഒന്നാമ*', 'ആദ്യ*', 'पहिला', 'पहिल्या', 'প্রথম', 'પહેલો', 'પહેલા', 'પહેલું', 'ਪਹਿਲਾ', 'ਪਹਿਲੇ', 'ପ୍ରଥମ',
      'mudhal', 'modhal', 'modala', 'modalane', 'onnamathe', 'aadyathe', 'pahila', 'pahilya', 'prothom', 'pratham', 'pahelo', 'pehlo'],
  2: ['இரண்டாவது', 'இரண்டாம்*', 'ரெண்டாவது', 'ಎರಡನೇ', 'ಎರಡನೆಯ', 'രണ്ടാമ*', 'दुसरा', 'दुसऱ्या', 'দ্বিতীয়', 'বিজો', 'બીજો', 'બીજા', 'બીજું', 'ਦੂਜਾ', 'ਦੂਜੇ', 'ଦ୍ୱିତୀୟ',
      'irandavathu', 'randavathu', 'rendavathu', 'erdane', 'eradane', 'eradaneya', 'randamathe', 'dusrya', 'ditiyo', 'dwitiyo', 'bijo', 'bija', 'dooja', 'duja', 'dooje'],
  3: ['மூன்றாவது', 'மூணாவது', 'ಮೂರನೇ', 'ಮೂರನೆಯ', 'മൂന്നാമ*', 'तिसरा', 'तिसऱ्या', 'তৃতীয়', 'ત્રીજો', 'ત્રીજા', 'ਤੀਜਾ', 'ਤੀਜੇ', 'ତୃତୀୟ',
      'moonavathu', 'moondravathu', 'moorane', 'moonnamathe', 'tisrya', 'tritiyo', 'trijo', 'trija', 'teeja', 'tija'],
};

export const EXTRA_RELATIONS = {
  after: ['தாண்டி', 'அப்புறம்', 'பிறகு', 'ನಂತರ', 'ಆದಮೇಲೆ', 'ದಾಟಿ', 'കഴിഞ്ഞ്', 'ശേഷം', 'नंतर', 'पुढे', 'পরে', 'পেরিয়ে', 'પછી', 'ਤੋਂ ਬਾਅਦ', 'ਬਾਅਦ', 'ପରେ',
          'thaandi', 'thandi', 'appuram', 'piragu', 'nantara', 'nanthara', 'daati', 'kazhinju', 'shesham', 'nantar', 'pudhe', 'pore', 'periye', 'pachhi', 'pachi', 'ton baad'],
  before: ['முன்பு', 'முன்னாடி', 'ಮೊದಲು', 'മുൻപ്', 'आधी', 'আগে', 'પહેલાં', 'ਪਹਿਲਾਂ', 'ଆଗରୁ',
           'munbu', 'munnadi', 'modhalu', 'munpu', 'aadhi', 'aage', 'pahelan', 'pehlon', 'aagaru'],
  near: ['அருகில்', 'அருகே', 'பக்கத்துல', 'பக்கத்தில்', 'கிட்ட', 'ಹತ್ತಿರ*', 'ಬಳಿ', 'ಪಕ್ಕ*', 'അടുത്ത്', 'അടുത്തു*', 'സമീപ*', 'जवळ', 'কাছে', 'পাশে', 'પાસે', 'નજીક', 'ਕੋਲ', 'ਨੇੜੇ', 'ପାଖରେ',
         'arugil', 'aruge', 'pakkathula', 'pakkathil', 'kitta', 'hathira', 'hattira', 'bali', 'aduthu', 'adutthu', 'sameepam', 'jawal', 'javal', 'kache', 'paashe', 'pashe', 'paase', 'pase', 'najik', 'kol', 'nede', 'nere', 'pakhare'],
  behind: ['பின்னால்', 'பின்னாடி', 'ಹಿಂದೆ', 'ಹಿಂಭಾಗ*', 'പിന്നിൽ', 'പുറകിൽ', 'मागे', 'পিছনে', 'পেছনে', 'પાછળ', 'ਪਿੱਛੇ', 'ପଛରେ',
           'pinnal', 'pinnadi', 'hinde', 'pinnil', 'purakil', 'maage', 'mage', 'pichone', 'pechone', 'pachhal', 'pachal', 'pichhe', 'pachare'],
  opposite: ['எதிரே', 'எதிர்ல', 'எதிரில்', 'ಎದುರು*', 'എതിർവശ*', 'എതിരെ', 'മുന്നിൽ', 'समोर', 'সামনে', 'উল্টো দিকে', 'સામે', 'ਸਾਹਮਣੇ', 'ସାମ୍ନାରେ',
             'edhire', 'ethire', 'ethirla', 'edhirla', 'eduru', 'edurige', 'ethirvasham', 'ethire', 'munnil', 'samor', 'ulto dike', 'saame', 'sahmne', 'samhne', 'samnare'],
  between: ['நடுவில்', 'இடையில்', 'ನಡುವೆ', 'മധ്യേ', 'मध्ये', 'মাঝে', 'વચ્ચે', 'ਵਿਚਕਾਰ', 'ମଝିରେ',
            'naduvil', 'idayil', 'naduve', 'madhye', 'madhe', 'majhe', 'vachche', 'vichkar', 'majhire'],
};

// Direction cues ("<city> side") are built from the loaded road's end labels: see client/src/voice/places.js.

export const EXTRA_URGENT = [
  // breathing / blood / accident / unconscious / heart
  'மூச்சு*', 'ரத்த*', 'இரத்த*', 'விபத்து*', 'மயக்க*', 'நெஞ்சு வலி',
  'ಉಸಿರು*', 'ರಕ್ತ*', 'ಅಪಘಾತ*', 'ಪ್ರಜ್ಞೆ*', 'ಎದೆ ನೋವು',
  'ശ്വാസ*', 'രക്ത*', 'അപകട*', 'ബോധ*', 'നെഞ്ചുവേദന*',
  'श्वास', 'रक्त', 'अपघात', 'बेशुद्ध',
  'শ্বাস*', 'রক্ত*', 'দুর্ঘটনা*', 'অজ্ঞান*', 'বুকে ব্যথা',
  'શ્વાસ*', 'લોહી*', 'અકસ્માત*', 'બેભાન*',
  'ਸਾਹ ਨਹੀਂ', 'ਖੂਨ*', 'ਹਾਦਸਾ*', 'ਬੇਹੋਸ਼*',
  'ଶ୍ୱାସ*', 'ରକ୍ତ*', 'ଦୁର୍ଘଟଣା*',
  'moochu', 'ratham', 'raththam', 'vibathu', 'vibaththu', 'mayakkam', 'usiru', 'raktha', 'apaghata', 'pragne',
  'shwasam', 'swasam', 'apakadam', 'bodham', 'apghat', 'beshuddha', 'beshudh', 'rokto', 'durghotona', 'ogyan', 'lohi',
  'akasmat', 'bebhan', 'haadsa', 'hadsa', 'saah nahi', 'not breathing', 'chest pain', 'fainted', 'injured', 'burn',
  // Everyday English, Devanagari Hindi and Telugu-script forms (romanized forms already above)
  'collapsed', 'collapse', 'not responding', 'not moving', 'seizure', 'ghayal', 'ghayal ho',
  'एक्सीडेंट', 'दुर्घटना', 'हादसा', 'घायल', 'सांस नहीं आ रही',
  'ప్రమాద*', 'యాక్సిడెంట్', 'గాయ*', 'స్పృహ*', 'ఊపిరి*',
];

export const YES_WORDS = ['aama', 'aamaa', 'aam', 'ஆமா', 'ஆமாம்', 'ஆம்', 'houdu', 'haudu', 'ಹೌದು', 'athe', 'അതെ', 'ഉവ്വ്', 'ho', 'हो', 'hyan', 'হ্যাঁ', 'ha', 'હા', 'ਹਾਂ', 'ହଁ', 'sari', 'சரி', 'ಸರಿ', 'ശരി', 'barobar', 'ঠিক'];
export const NO_WORDS = ['illa', 'illai', 'இல்லை', 'இல்ல', 'ಇಲ್ಲ', 'ഇല്ല', 'alla', 'അല്ല', 'nahi', 'नाही', 'না', 'ના', 'ਨਹੀਂ', 'ନା', 'beda', 'ಬೇಡ', 'venda', 'வேண்டாம்'];

/** Supported caller languages (BCP-47 → label), shared with the client. */
export const LANGUAGES = {
  'hi-IN': 'Hindi', 'te-IN': 'Telugu', 'ta-IN': 'Tamil', 'kn-IN': 'Kannada', 'ml-IN': 'Malayalam',
  'mr-IN': 'Marathi', 'bn-IN': 'Bengali', 'gu-IN': 'Gujarati', 'pa-IN': 'Punjabi', 'or-IN': 'Odia', 'en-IN': 'English',
};
