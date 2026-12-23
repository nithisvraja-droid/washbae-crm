// Tamil for everything a customer sees. Used by the browser pages (book, my) and by the server
// (bill page, receipts, WhatsApp texts), so a sentence is translated in one place only.
// The English text is the key: tr('ta', 'Book pickup'). Anything not listed here stays in English.
export const LANGS = ['en', 'ta'];

export const TA = {
  // shared
  'Washbae': 'Washbae',
  'Today': 'இன்று',
  'Erode': 'ஈரோடு',
  'Tiruppur': 'திருப்பூர்',
  'Branch': 'கிளை',
  'Which branch is near you?': 'உங்களுக்கு அருகில் உள்ள கிளை எது?',
  'Please choose a branch first.': 'முதலில் ஒரு கிளையைத் தேர்ந்தெடுக்கவும்.',
  'Pay {amount} to {branch} by UPI': '{branch} கிளைக்கு {amount} UPI மூலம் செலுத்து',
  'Tomorrow': 'நாளை',
  'Total': 'மொத்தம்',
  'Paid': 'செலுத்தியது',
  'Balance': 'மீதி',
  'Discount': 'தள்ளுபடி',
  'Privacy policy': 'தனியுரிமைக் கொள்கை',
  'Open {hours}': 'கடை நேரம்: {hours}',
  'Pickup': 'பிக்அப்',
  'Account': 'கணக்கு',
  'Laundry app': 'சலவை ஆப்',
  'Bill & tracking': 'பில் & நிலை',

  // booking
  'Free pickup': 'இலவச பிக்அப்',
  'Book a pickup': 'பிக்அப் பதிவு',
  'We collect your clothes from your door': 'உங்கள் வீட்டு வாசலிலேயே துணிகளை வாங்கிக்கொள்கிறோம்',
  'prices & my orders': 'விலைகள் & என் ஆர்டர்கள்',
  'Your name': 'உங்கள் பெயர்',
  'Mobile number': 'மொபைல் எண்',
  'Pickup address': 'பிக்அப் முகவரி',
  'Door no, street, area, landmark': 'கதவு எண், தெரு, பகுதி, அடையாளம்',
  'Day': 'நாள்',
  'Time': 'நேரம்',
  'Anything we should know? (optional)': 'எங்களுக்குச் சொல்ல வேண்டியது (விருப்பம்)',
  'e.g. 2 silk sarees for dry clean': 'எ.கா. 2 பட்டுப் புடவை, டிரை கிளீன்',
  'Book pickup': 'பிக்அப் பதிவு செய்',
  'Pickup booked': 'பிக்அப் பதிவாகிவிட்டது',
  "We'll call or WhatsApp you before we arrive. Once your clothes are billed, you'll get a link to track them and pay online.":
    'வருவதற்கு முன் உங்களை அழைப்போம் அல்லது WhatsApp செய்வோம். பில் போட்டதும், துணிகளின் நிலையைப் பார்க்கவும் பணம் செலுத்தவும் ஒரு லிங்க் வரும்.',
  'Message us on WhatsApp': 'WhatsApp-ல் எங்களுக்கு எழுதுங்கள்',
  'Please fill in your name, a 10-digit mobile number and your address.': 'உங்கள் பெயர், 10 இலக்க மொபைல் எண், முகவரி ஆகியவற்றை நிரப்புங்கள்.',
  'No internet right now. Check your connection and tap Book pickup again. You will not be booked twice.':
    'இப்போது இணையம் இல்லை. இணைப்பைச் சரிபார்த்து மீண்டும் பதிவு செய்யுங்கள். இரண்டு முறை பதிவாகாது.',
  'The shop server is busy. Please try again in a moment.': 'சிறிது நேரம் கழித்து மீண்டும் முயற்சி செய்யுங்கள்.',
  'Too many bookings from this phone. Please call the shop.': 'இந்த மொபைலிலிருந்து அதிக பதிவுகள் வந்துள்ளன. கடையை அழையுங்கள்.',
  'Could not book. Please try again.': 'பதிவு செய்ய முடியவில்லை. மீண்டும் முயற்சி செய்யுங்கள்.',
  'You already booked this pickup: {no} · {slot}': 'இந்த பிக்அப் ஏற்கனவே பதிவாகியுள்ளது: {no} · {slot}',
  'Booking {no} · {slot}': 'பதிவு எண் {no} · {slot}',

  // my account: login
  'My orders': 'என் ஆர்டர்கள்',
  'Track orders, pay dues and book pickups': 'ஆர்டர் நிலை, பணம் செலுத்துதல், பிக்அப் பதிவு',
  'Your mobile number': 'உங்கள் மொபைல் எண்',
  '6-digit code': '6 இலக்க குறியீடு',
  'Any bill or booking number': 'பில் எண் அல்லது பதிவு எண்',
  'Send me a code': 'குறியீடு அனுப்பு',
  'Open my account': 'என் கணக்கைத் திற',
  'Send a new code': 'புதிய குறியீடு அனுப்பு',
  'Log in': 'உள்நுழை',
  'Log out': 'வெளியேறு',
  'New customers can sign up the same way.': 'புதிய வாடிக்கையாளர்களும் இப்படியே சேரலாம்.',
  'Your bill number is on the WhatsApp bill we sent you.': 'நாங்கள் WhatsApp-ல் அனுப்பிய பில்லில் பில் எண் இருக்கும்.',
  'Or book a pickup without logging in.': 'உள்நுழையாமலேயே பிக்அப் பதிவு செய்யலாம்.',
  'Code sent on {via}. It works for 10 minutes.': '{via}-ல் குறியீடு அனுப்பப்பட்டது. 10 நிமிடங்கள் செல்லும்.',
  'Price list': 'விலைப் பட்டியல்',
  '{n} day': '{n} நாள்',
  '{n} days': '{n} நாட்கள்',
  'Too many tries. Please wait a few minutes.': 'அதிக முயற்சிகள். சில நிமிடங்கள் காத்திருங்கள்.',
  'Something went wrong': 'ஏதோ தவறு நடந்துவிட்டது',
  'Something went wrong. Try again.': 'ஏதோ தவறு நடந்துவிட்டது. மீண்டும் முயற்சி செய்யுங்கள்.',
  'Loading…': 'ஏற்றுகிறது…',

  // my account: inside
  'Hi {name}': 'வணக்கம் {name}',
  'there': '',
  '{n} order': '{n} ஆர்டர்',
  '{n} orders': '{n} ஆர்டர்கள்',
  'To pay': 'செலுத்த வேண்டியது',
  '{n} order in progress': '{n} ஆர்டர் வேலையில் உள்ளது',
  '{n} orders in progress': '{n} ஆர்டர்கள் வேலையில் உள்ளன',
  'Pay {amount} by UPI': '{amount} UPI-ல் செலுத்து',
  '+ New address': '+ புதிய முகவரி',
  'Notes (optional)': 'குறிப்பு (விருப்பம்)',
  'Pickup {no}': 'பிக்அப் {no}',
  'Assigned': 'ஊழியர் வருவார்',
  'Booked': 'பதிவானது',
  'Earliest slot': 'முதல் நேரம்',
  '{n} pcs': '{n} துணிகள்',
  '{amount} due': '{amount} மீதி',
  'Pay / track': 'செலுத்து / நிலை பார்',
  'No orders yet.': 'இன்னும் ஆர்டர்கள் இல்லை.',
  'Something wrong?': 'ஏதாவது பிரச்சினையா?',
  'Order': 'ஆர்டர்',
  'Not about one order': 'குறிப்பிட்ட ஆர்டர் இல்லை',
  'About': 'எதைப் பற்றி',
  'Choose…': 'தேர்வு செய்க…',
  'Damage or stain': 'சேதம் அல்லது கறை',
  'Missing item': 'துணி காணவில்லை',
  'Delay': 'தாமதம்',
  'Billing or payment': 'பில் அல்லது பணம்',
  'Other': 'மற்றவை',
  'What happened': 'என்ன நடந்தது',
  'Send to the shop': 'கடைக்கு அனுப்பு',
  'Sent ({no}). The shop will contact you.': 'அனுப்பப்பட்டது ({no}). கடையிலிருந்து தொடர்பு கொள்வார்கள்.',
  'Payments': 'பணம் செலுத்தியவை',
  'No payments yet.': 'இன்னும் பணம் செலுத்தவில்லை.',
  'My details': 'என் விவரங்கள்',
  'Name': 'பெயர்',
  'Saved addresses': 'சேமித்த முகவரிகள்',
  'Address {n}': 'முகவரி {n}',
  'Send me offers on WhatsApp': 'சலுகைகளை WhatsApp-ல் அனுப்புங்கள்',
  'Language for pages and WhatsApp messages': 'பக்கங்கள் மற்றும் WhatsApp செய்திகளின் மொழி',
  'Save details': 'விவரங்களைச் சேமி',
  'Saved': 'சேமிக்கப்பட்டது',
  'Delete your account, saved addresses and offer settings. Past bills stay with the shop for tax records.':
    'உங்கள் கணக்கு, சேமித்த முகவரிகள், சலுகை அமைப்புகள் நீக்கப்படும். பழைய பில்கள் வரி பதிவுக்காக கடையிலேயே இருக்கும்.',
  'Delete my account': 'என் கணக்கை நீக்கு',
  'Delete your account? Your saved details are removed and open pickup requests are cancelled. This cannot be undone.':
    'கணக்கை நீக்கவா? சேமித்த விவரங்கள் நீக்கப்படும், பதிவு செய்த பிக்அப்கள் ரத்தாகும். இதை மாற்ற முடியாது.',
  'Your account was deleted': 'உங்கள் கணக்கு நீக்கப்பட்டது',
  'You already have pickup {no} booked': 'பிக்அப் {no} ஏற்கனவே பதிவாகியுள்ளது',
  'Pickup {no} booked': 'பிக்அப் {no} பதிவாகிவிட்டது',
  'Rate {no}': '{no}-க்கு மதிப்பெண்',
  'Thanks! Anything we can do better? (optional)': 'நன்றி! நாங்கள் எதை மேம்படுத்தலாம்? (விருப்பம்)',
  'Thanks for rating us!': 'மதிப்பெண் கொடுத்ததற்கு நன்றி!',

  // status and stations
  'In process': 'வேலையில் உள்ளது',
  'Received': 'பெறப்பட்டது',
  'Washing': 'துவைத்தல்',
  'Dry cleaning': 'டிரை கிளீனிங்',
  'Drying': 'உலர்த்துதல்',
  'Ironing': 'இஸ்திரி',
  'Packing': 'பேக்கிங்',
  'Ready': 'தயார்',
  'Ready for pickup': 'எடுத்துச் செல்லத் தயார்',
  'Out for delivery': 'டெலிவரிக்குப் புறப்பட்டது',
  'Partly collected': 'ஒரு பகுதி பெறப்பட்டது',
  'Collected': 'பெற்றுக்கொண்டீர்கள்',
  'Delivered': 'டெலிவரி ஆனது',
  'Cancelled': 'ரத்து',
  'now': 'இப்போது',
  'Shelf {shelf}': 'அலமாரி {shelf}',
  'with {name}': '{name} கொண்டு வருகிறார்',
  '{n} of {total} pieces': '{total}-ல் {n} துணிகள்',

  // bill page
  'Bill': 'பில்',
  'Tax invoice': 'வரி பில்',
  'Bill {no}': 'பில் {no}',
  'Bill not found': 'பில் கிடைக்கவில்லை',
  'This bill link is not valid.': 'இந்த பில் லிங்க் சரியானது அல்ல.',
  'Ready by {date}': 'தயாராகும் நாள்: {date}',
  'This order was cancelled.': 'இந்த ஆர்டர் ரத்து செய்யப்பட்டது.',
  'Pay {amount} online': '{amount} ஆன்லைனில் செலுத்து',
  'UPI, cards, net banking, wallets': 'UPI, கார்டு, நெட் பேங்கிங், வாலட்',
  'Pay {amount} by UPI app': '{amount} UPI ஆப்பில் செலுத்து',
  'Thank you! We are confirming your payment with the bank. This page will show the receipt in a minute.':
    'நன்றி! வங்கியுடன் உறுதி செய்கிறோம். ஒரு நிமிடத்தில் இங்கே ரசீது தெரியும்.',
  'Payment received. Thank you!': 'பணம் பெறப்பட்டது. நன்றி!',
  'The payment did not go through. Please try again, or pay by UPI or at the shop. If money left your account, show the bank message at the shop and we will sort it out.':
    'பணம் செலுத்த முடியவில்லை. மீண்டும் முயற்சி செய்யுங்கள், அல்லது UPI மூலமாகவோ கடையிலோ செலுத்துங்கள். கணக்கிலிருந்து பணம் போயிருந்தால், வங்கிச் செய்தியைக் கடையில் காட்டுங்கள், சரி செய்து தருகிறோம்.',
  'Online payment is not available right now. Please pay by UPI or at the shop.': 'இப்போது ஆன்லைனில் செலுத்த முடியாது. UPI மூலமாகவோ கடையிலோ செலுத்துங்கள்.',
  'Taxable': 'வரிக்குரிய தொகை',
  'Customer GSTIN': 'வாடிக்கையாளர் GSTIN',
  'How did we do?': 'எங்கள் சேவை எப்படி இருந்தது?',
  'Anything we can do better? (optional)': 'நாங்கள் எதை மேம்படுத்தலாம்? (விருப்பம்)',
  'Send rating': 'மதிப்பெண் அனுப்பு',
  'Garment notes: {notes}': 'துணி குறிப்பு: {notes}',
  'Photos taken at the counter': 'கடையில் எடுத்த படங்கள்',
  'These show how your clothes were when we received them.': 'துணிகளை வாங்கியபோது எப்படி இருந்தன என்பதை இவை காட்டுகின்றன.',
  'Photo {n}': 'படம் {n}',
  'Something wrong? Report a problem': 'பிரச்சினையா? எங்களுக்குச் சொல்லுங்கள்',
  'Thanks. We got it ({no}). The shop will call or WhatsApp you.': 'நன்றி. எங்களுக்குக் கிடைத்தது ({no}). கடையிலிருந்து அழைப்பார்கள் அல்லது WhatsApp செய்வார்கள்.',
  'What is it about?': 'எதைப் பற்றி?',
  'Tell us what happened': 'என்ன நடந்தது என்று சொல்லுங்கள்',
  'Cash': 'ரொக்கம்',
  'UPI': 'UPI',
  'Card': 'கார்டு',
  'Online': 'ஆன்லைன்',
  'Receipts': 'ரசீதுகள்',
  'refunded by {mode}': '{mode} மூலம் திருப்பித் தரப்பட்டது',
  'Download PDF bill': 'PDF பில் பதிவிறக்கு',
  'All my orders & book a pickup': 'என் எல்லா ஆர்டர்கள் & பிக்அப் பதிவு',
  'This page updates by itself.': 'இந்தப் பக்கம் தானாகவே புதுப்பிக்கப்படும்.',

  // receipt page
  'Receipt not found': 'ரசீது கிடைக்கவில்லை',
  'This receipt link is not valid.': 'இந்த ரசீது லிங்க் சரியானது அல்ல.',
  'Receipt {no}': 'ரசீது {no}',
  'Payment receipt': 'பண ரசீது',
  'Amount received': 'பெற்ற தொகை',
  'For bill': 'பில்',
  'Paid by': 'செலுத்திய முறை',
  'Received by': 'பெற்றவர்',
  'Balance on this bill': 'இந்த பில்லில் மீதி',
  'View bill & tracking': 'பில் & நிலை பார்',

  // welcome page
  'Welcome': 'வரவேற்கிறோம்',
  'Welcome to': 'வரவேற்கிறோம்',
  'Laundry & dry clean': 'சலவை & டிரை கிளீன்',
  'Doorstep pickup & delivery': 'வீட்டு வாசலிலேயே பிக்அப் & டெலிவரி',
  'Safe & gentle cleaning that keeps clothes fresh': 'துணிகளைப் பாதுகாக்கும் மென்மையான சலவை',
  'Track every order live': 'ஒவ்வொரு ஆர்டரின் நிலையையும் நேரடியாகப் பார்க்கலாம்',
  'Pay by UPI and get receipts on WhatsApp': 'UPI-ல் செலுத்தி WhatsApp-ல் ரசீது பெறலாம்',
  'Book a free pickup': 'இலவச பிக்அப் பதிவு செய்',
  'Track my orders & pay': 'என் ஆர்டர்களைப் பார் & செலுத்து',
  'Staff login': 'ஊழியர் உள்நுழைவு',

  // email and Google accounts, home delivery
  'Continue with Google': 'Google மூலம் தொடர்க',
  'or': 'அல்லது',
  'Email address': 'மின்னஞ்சல் முகவரி',
  'Email me a code': 'மின்னஞ்சலில் குறியீடு அனுப்பு',
  'This email already belongs to another account': 'இந்த மின்னஞ்சல் வேறொரு கணக்கில் உள்ளது',
  'Google sign-in did not finish. Please try again.': 'Google உள்நுழைவு முடியவில்லை. மீண்டும் முயற்சி செய்யுங்கள்.',
  'New here? This creates your account.': 'புதியவரா? இதிலேயே உங்கள் கணக்கு உருவாகும்.',
  'or use your mobile number': 'அல்லது மொபைல் எண்ணைப் பயன்படுத்துங்கள்',
  'Add this email': 'இந்த மின்னஞ்சலைச் சேர்',
  'Code sent to {email}. It works for 10 minutes. Check spam too.': '{email}-க்கு குறியீடு அனுப்பப்பட்டது. 10 நிமிடங்கள் செல்லும். Spam-லும் பாருங்கள்.',
  'Almost done': 'கிட்டத்தட்ட முடிந்தது',
  'Give the number {phone} at the shop. We link your orders to this account at the counter, or enter a bill number below to do it now.': 'கடையில் {phone} என்ற எண்ணைச் சொல்லுங்கள். கவுண்டரில் உங்கள் ஆர்டர்களை இந்தக் கணக்குடன் இணைப்போம். இப்போதே இணைக்க, கீழே பில் எண்ணை உள்ளிடுங்கள்.',
  'See your orders now': 'உங்கள் ஆர்டர்களை இப்போதே பாருங்கள்',
  'Add your mobile number': 'உங்கள் மொபைல் எண்ணைச் சேருங்கள்',
  'Your bills are saved under your mobile number.': 'உங்கள் பில்கள் மொபைல் எண்ணில் சேமிக்கப்பட்டுள்ளன.',
  'A bill number, if you have one': 'பில் எண் (இருந்தால்)',
  'Save': 'சேமி',
  'Show my orders': 'என் ஆர்டர்களைக் காட்டு',
  'Cancel': 'ரத்து செய்',
  'Cancel this pickup?': 'இந்த பிக்அப்பை ரத்து செய்யவா?',
  'Pickup cancelled': 'பிக்அப் ரத்தாகிவிட்டது',
  'Cleaning': 'சலவையில்',
  'Ready to collect': 'எடுத்துச் செல்லத் தயார்',
  'Home delivery booked: {slot}': 'வீட்டு டெலிவரி பதிவாகியுள்ளது: {slot}',
  'Deliver it to my home': 'வீட்டிற்கு டெலிவரி செய்யுங்கள்',
  'Delivery address': 'டெலிவரி முகவரி',
  'Book home delivery': 'வீட்டு டெலிவரி பதிவு செய்',
  'Home delivery booked': 'வீட்டு டெலிவரி பதிவாகிவிட்டது',
  'In progress': 'நடந்துகொண்டிருப்பவை',
  'Past orders': 'பழைய ஆர்டர்கள்',
  'Find by bill number or garment': 'பில் எண் அல்லது துணியால் தேடுங்கள்',
  'Send bills and updates to {email}': 'பில்களையும் தகவல்களையும் {email}-க்கு அனுப்புங்கள்',
  'Email login': 'மின்னஞ்சல் உள்நுழைவு',
  'Code by email': 'மின்னஞ்சலில் குறியீடு',
  'Add your email to log in with it and get every bill in your inbox.': 'மின்னஞ்சலைச் சேர்த்தால் அதன் மூலம் உள்நுழையலாம், எல்லா பில்களும் மின்னஞ்சலில் வரும்.',
  'Connect Google': 'Google-ஐ இணை',
  'Your bill {no}': 'உங்கள் பில் {no}',
  'Order {no}: work has started': 'ஆர்டர் {no}: வேலை தொடங்கிவிட்டது',
  'Order {no} is ready': 'ஆர்டர் {no} தயார்',
  'Order {no} is out for delivery': 'ஆர்டர் {no} டெலிவரிக்குப் புறப்பட்டது',
  'Payment receipt for {no}': 'பணம் பெற்ற ரசீது {no}',
  'Payment pending at {shop}': '{shop}: செலுத்த வேண்டிய மீதி',
  'How did we do? Order {no}': 'எங்கள் சேவை எப்படி? ஆர்டர் {no}',
  'Order {no} needs a little more time': 'ஆர்டர் {no}-க்கு இன்னும் சிறிது நேரம் தேவை',
  'Shop alert: {no}': 'கடை அறிவிப்பு: {no}',
  'Rate your order': 'மதிப்பெண் கொடுங்கள்',
  'You get these updates because this email is on your {shop} account. You can switch them off in My details.': 'உங்கள் {shop} கணக்கில் இந்த மின்னஞ்சல் இருப்பதால் இவை வருகின்றன. "என் விவரங்கள்" பகுதியில் நிறுத்தலாம்.',
  'Your login code is': 'உங்கள் உள்நுழைவு குறியீடு',
  '{code} is your {shop} login code': '{code} உங்கள் {shop} உள்நுழைவு குறியீடு',
  'It works for 10 minutes. If you did not ask for it, ignore this email.': '10 நிமிடங்கள் செல்லும். நீங்கள் கேட்கவில்லை என்றால் இதைப் புறக்கணியுங்கள்.',
  'Email login is not set up yet': 'மின்னஞ்சல் உள்நுழைவு இன்னும் தயாராகவில்லை',
  'Too many codes. Try again in an hour.': 'அதிக குறியீடுகள் அனுப்பப்பட்டன. ஒரு மணி நேரம் கழித்து முயற்சி செய்யுங்கள்.',
  'Enter a valid email address': 'சரியான மின்னஞ்சல் முகவரியை உள்ளிடுங்கள்',
  'Too many tries. Please wait an hour, or ask at the shop.': 'அதிக முயற்சிகள். ஒரு மணி நேரம் காத்திருங்கள், அல்லது கடையில் கேளுங்கள்.',
  'Your mobile number is already linked. Ask the shop to change it.': 'உங்கள் மொபைல் எண் ஏற்கனவே இணைக்கப்பட்டுள்ளது. மாற்ற கடையில் கேளுங்கள்.',
  'Add your mobile number first': 'முதலில் உங்கள் மொபைல் எண்ணைச் சேருங்கள்',
  'This order cannot be delivered. Please call the shop.': 'இந்த ஆர்டரை டெலிவரி செய்ய முடியாது. கடையை அழையுங்கள்.',
  'Home delivery is already booked for this order': 'இந்த ஆர்டருக்கு வீட்டு டெலிவரி ஏற்கனவே பதிவாகியுள்ளது',
  'This pickup is already done or cancelled': 'இந்த பிக்அப் ஏற்கனவே முடிந்தது அல்லது ரத்தானது',

  // messages the server sends back
  'Enter a valid 10-digit mobile number': 'சரியான 10 இலக்க மொபைல் எண்ணை உள்ளிடுங்கள்',
  'Login codes are not set up yet': 'உள்நுழைவு குறியீடு இன்னும் தயாராகவில்லை',
  'A code was just sent. Wait a minute before asking again.': 'இப்போதுதான் குறியீடு அனுப்பப்பட்டது. ஒரு நிமிடம் காத்திருங்கள்.',
  'Too many codes for this number. Try again in an hour.': 'இந்த எண்ணுக்கு அதிக குறியீடுகள் அனுப்பப்பட்டன. ஒரு மணி நேரம் கழித்து முயற்சி செய்யுங்கள்.',
  "Couldn't send the code. Please try again in a minute.": 'குறியீடு அனுப்ப முடியவில்லை. ஒரு நிமிடம் கழித்து முயற்சி செய்யுங்கள்.',
  'The code has expired. Ask for a new one.': 'குறியீட்டின் நேரம் முடிந்துவிட்டது. புதியதைக் கேளுங்கள்.',
  'Wrong code. Check the latest message and try again.': 'தவறான குறியீடு. கடைசியாக வந்த செய்தியைப் பார்த்து மீண்டும் முயற்சி செய்யுங்கள்.',
  'Log in with the code we send to your mobile': 'உங்கள் மொபைலுக்கு அனுப்பும் குறியீட்டால் உள்நுழையுங்கள்',
  "That number and bill don't match. Use a bill number (WB-…) or booking number (J-…) sent to this mobile.":
    'அந்த மொபைல் எண்ணும் பில் எண்ணும் பொருந்தவில்லை. இந்த மொபைலுக்கு வந்த பில் எண் (WB-…) அல்லது பதிவு எண்ணை (J-…) உள்ளிடுங்கள்.',
  'You can rate an order once, after it is delivered': 'டெலிவரி ஆன பிறகு ஒரு முறை மட்டுமே மதிப்பெண் கொடுக்கலாம்',
  'Choose what the problem is about': 'பிரச்சினை எதைப் பற்றி என்று தேர்வு செய்யுங்கள்',
  'You already have 5 open issues. The shop will call you soon.': 'உங்கள் 5 புகார்கள் ஏற்கனவே உள்ளன. கடையிலிருந்து விரைவில் அழைப்பார்கள்.',
  'That order is not on your account': 'அந்த ஆர்டர் உங்கள் கணக்கில் இல்லை',

  // pieces of WhatsApp texts
  'our delivery staff': 'எங்கள் ஊழியர்',
  'the earliest slot': 'முதல் நேரம்',
};

export function tr(lang, s, vars) {
  let out = lang === 'ta' && TA[s] !== undefined ? TA[s] : s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
  return out;
}

// The shop types its own item names in English. Common ones are shown in Tamil; others stay as typed.
const WORDS = {
  'wash & iron': 'சலவை & இஸ்திரி', 'wash and iron': 'சலவை & இஸ்திரி', 'iron only': 'இஸ்திரி மட்டும்', 'iron': 'இஸ்திரி', 'steam iron': 'ஸ்டீம் இஸ்திரி',
  'dry clean': 'டிரை கிளீன்', 'dry cleaning': 'டிரை கிளீன்', 'wash & fold': 'சலவை & மடிப்பு', 'wash only': 'சலவை மட்டும்',
  'shirt': 'சட்டை', 'pant': 'பேன்ட்', 'pants': 'பேன்ட்', 't-shirt': 'டி-ஷர்ட்', 'jeans': 'ஜீன்ஸ்', 'shorts': 'ஷார்ட்ஸ்', 'churidar set': 'சுடிதார் செட்', 'churidar': 'சுடிதார்',
  'saree': 'புடவை', 'cotton saree': 'காட்டன் புடவை', 'silk saree': 'பட்டுப் புடவை', 'blouse': 'ரவிக்கை', 'dhoti': 'வேட்டி', 'silk dhoti': 'பட்டு வேட்டி', 'lungi': 'லுங்கி',
  'suit (2 pc)': 'சூட் (2 பீஸ்)', 'suit (3 pc)': 'சூட் (3 பீஸ்)', 'blazer': 'பிளேசர்', 'coat': 'கோட்', 'sweater': 'ஸ்வெட்டர்', 'jacket': 'ஜாக்கெட்', 'kurta': 'குர்தா', 'kurti': 'குர்தி', 'lehenga': 'லெஹங்கா',
  'bedsheet': 'பெட்ஷீட்', 'pillow cover': 'தலையணை உறை', 'blanket': 'போர்வை', 'curtain': 'திரைச்சீலை', 'towel': 'துண்டு', 'school uniform': 'பள்ளிச் சீருடை',
};
export const itemName = (lang, name) => (lang !== 'ta' ? String(name) : String(name).split(' – ').map((x) => WORDS[x.trim().toLowerCase()] || x).join(' – '));

// Dates and pickup slots are stored in English ("Sat, 19 Dec, 3 – 6 pm") so staff read them the same way for everyone.
const DATE_TA = {
  Mon: 'திங்கள்', Tue: 'செவ்வாய்', Wed: 'புதன்', Thu: 'வியாழன்', Fri: 'வெள்ளி', Sat: 'சனி', Sun: 'ஞாயிறு',
  Jan: 'ஜன', Feb: 'பிப்', Mar: 'மார்ச்', Apr: 'ஏப்', May: 'மே', Jun: 'ஜூன்', June: 'ஜூன்', Jul: 'ஜூலை', July: 'ஜூலை', Aug: 'ஆக', Sep: 'செப்', Sept: 'செப்', Oct: 'அக்', Nov: 'நவ', Dec: 'டிச',
};
export const SLOTS = { '9 am – 12 pm': 'காலை 9 – 12', '12 – 3 pm': 'மதியம் 12 – 3', '3 – 6 pm': 'மாலை 3 – 6', '6 – 8 pm': 'மாலை 6 – 8' };
export function dateText(lang, s) {
  if (lang !== 'ta') return String(s ?? '');
  let out = String(s ?? '');
  // Longest first, so "9 am – 12 pm" is not half-matched by a shorter slot.
  for (const [en, ta] of Object.entries(SLOTS).sort((a, b) => b[0].length - a[0].length)) out = out.replace(en, ta);
  return out.replace(/\b[A-Z][a-z]{2,3}\b/g, (w) => DATE_TA[w] || w).replace(/\bToday\b/, 'இன்று').replace(/\bTomorrow\b/, 'நாளை')
    .replace(/(\d{1,2}:\d{2})\s*(am|pm)\b/i, (m, t, ap) => `${ap.toLowerCase() === 'am' ? 'முற்பகல்' : 'பிற்பகல்'} ${t}`);
}

// ---------- browser only ----------
export const pageLang = () => {
  const m = document.cookie.match(/(?:^|; )lang=(en|ta)\b/);
  return m ? m[1] : 'en';
};
export const hasLang = () => /(?:^|; )lang=(en|ta)\b/.test(document.cookie);
export function setPageLang(lang) {
  document.cookie = `lang=${lang === 'ta' ? 'ta' : 'en'}; path=/; max-age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
  document.documentElement.lang = lang;
}
/** The switch in the page header: always written in the other language, so its reader can find it. */
export const langButton = (lang) => `<button class="lang" id="lang" type="button" lang="${lang === 'ta' ? 'en' : 'ta'}">${lang === 'ta' ? 'English' : 'தமிழ்'}</button>`;
