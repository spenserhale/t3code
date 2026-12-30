import { openRouterIcon, xaiIcon } from "@t3tools/client-runtime/provider-clients";
import {
  providerInstanceGlyphs,
  providerInstanceInitials,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { CloudIcon } from "lucide-react";
import { memo, type SVGProps } from "react";

import { cn } from "~/lib/utils";
import { AnthropicIcon, GoogleIcon, OllamaIcon, OpenAI, type Icon } from "../Icons";
import { providerClients } from "../settings/providerDriverMeta";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ProviderPackageIcon } from "./ProviderPackageIcon";
import { normalizeSubProviderKey } from "./modelPickerSubProviders";

// Unlid open-lid mark from https://unlid.ai.
const UnlidIcon: Icon = (props) => (
  <svg
    {...props}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 11v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
    <path d="M3 11h18" />
    <path d="M6.5 6.5 18 3.5" />
    <path d="M18 3.5v3" />
  </svg>
);

// Brand marks from models.dev/logos.
const ZaiIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M20.1312 7.50002L17.4088 11.1913H5.81625L8.5375 7.50002H20.1325H20.1312ZM34.0675 28.81L31.3475 32.5H19.795L22.5125 28.81H34.0675ZM35 7.50002L16.58 32.5H5L23.42 7.50002H35Z" />
  </svg>
);

const GitHubCopilotIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M35.3993 26.4544C34.2871 28.3855 27.8314 32.9425 20 32.9425C12.1686 32.9425 5.71288 28.3855 4.60075 26.4544C4.5427 26.3532 4.50826 26.2401 4.5 26.1237V22.418C4.51199 22.3209 4.53496 22.2256 4.56846 22.1338C5.04896 20.9261 6.30833 19.1733 7.93325 18.7031C8.14896 18.149 8.468 17.3404 8.76508 16.7437C8.71727 16.2776 8.69485 15.8094 8.69792 15.3409C8.69792 13.6217 9.06217 12.113 10.1601 10.9906C10.6729 10.4662 11.3097 10.0644 12.064 9.76091C13.871 8.29357 16.4453 7.05745 19.9716 7.05745C23.4978 7.05745 26.129 8.29357 27.936 9.76091C28.6903 10.0644 29.3271 10.4662 29.8399 10.9906C30.9378 12.113 31.3021 13.6217 31.3021 15.3409C31.3021 15.8162 31.284 16.2877 31.2349 16.7437C31.532 17.3404 31.851 18.149 32.0667 18.7031C33.6917 19.1733 34.951 20.9261 35.4315 22.1338C35.4677 22.2248 35.4908 22.3205 35.5 22.418V26.1237C35.4917 26.2401 35.4573 26.3532 35.3993 26.4544ZM20.2222 18.7147H19.7778C19.6422 18.945 19.4889 19.1644 19.3193 19.3709C18.3247 20.5941 16.8419 21.2981 14.7881 21.2981C12.56 21.2981 10.9273 20.8344 9.90304 19.6719C9.86495 19.6283 9.82833 19.5835 9.79325 19.5375L9.66667 19.6719V28.1775C11.5202 29.1837 15.4972 30.992 20 30.992C24.5028 30.992 28.4798 29.1837 30.3333 28.1775V19.6719L30.2067 19.5375C30.2067 19.5375 30.1641 19.5957 30.097 19.6719C29.0727 20.8344 27.44 21.2981 25.2119 21.2981C23.1581 21.2981 21.6753 20.5941 20.6807 19.3709C20.5111 19.1644 20.3578 18.945 20.2222 18.7147ZM23.2292 22.9127C23.9383 22.9127 24.5208 23.4952 24.5208 24.2043V26.7877C24.5208 27.4968 23.9383 28.0793 23.2292 28.0793C22.52 28.0793 21.9375 27.4968 21.9375 26.7877V24.2043C21.9375 23.4952 22.52 22.9127 23.2292 22.9127ZM16.7708 22.9127C17.48 22.9127 18.0625 23.4952 18.0625 24.2043V26.7877C18.0625 27.4968 17.48 28.0793 16.7708 28.0793C16.0617 28.0793 15.4792 27.4968 15.4792 26.7877V24.2043C15.4792 23.4952 16.0617 22.9127 16.7708 22.9127ZM21.0501 14.9237C21.2258 16.289 21.5707 17.3947 22.1842 18.149C22.7551 18.8517 23.649 19.3606 25.2119 19.3606C27.2437 19.3606 28.1724 18.9253 28.6438 18.3905C29.1398 17.8287 29.3646 16.9051 29.3646 15.3409C29.3646 13.8684 29.0507 12.9552 28.454 12.3455C27.8378 11.7152 26.7502 11.2321 24.8063 11.0216C22.8856 10.8136 21.975 11.1998 21.5345 11.7049C21.187 12.1014 20.97 12.7485 20.9688 13.7431V13.7702C20.9688 14.1121 20.9959 14.4966 21.0501 14.9237ZM18.9499 14.9237C19.0041 14.4966 19.0312 14.1117 19.0312 13.7689V13.7431C19.03 12.7485 18.813 12.1014 18.4655 11.7049C18.025 11.1998 17.1144 10.8136 15.1937 11.0216C13.2498 11.2321 12.1622 11.7152 11.546 12.3455C10.9493 12.9552 10.6354 13.8684 10.6354 15.3409C10.6354 16.9051 10.8615 17.8287 11.3562 18.3905C11.8276 18.9253 12.7563 19.3606 14.7881 19.3606C16.351 19.3606 17.2449 18.8517 17.8158 18.149C18.4293 17.3947 18.7742 16.289 18.9499 14.9237Z" />
  </svg>
);

const DeepSeekIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M35.6638 9.91965C35.3251 9.75432 35.1785 10.0703 34.9811 10.2316C34.9131 10.2836 34.8558 10.3516 34.7985 10.413C34.3025 10.9423 33.7238 11.289 32.9678 11.2476C31.8625 11.1863 30.9186 11.533 30.0839 12.3783C29.9066 11.3356 29.3173 10.7143 28.4213 10.3143C27.9519 10.1063 27.4773 9.89965 27.148 9.44766C26.9186 9.12633 26.856 8.76767 26.7413 8.41568C26.668 8.20235 26.5946 7.98502 26.3506 7.94902C26.084 7.90769 25.98 8.13035 25.876 8.31702C25.4587 9.07967 25.2973 9.91965 25.3133 10.7703C25.3493 12.6849 26.1573 14.2102 27.764 15.2942C27.9466 15.4182 27.9933 15.5435 27.9359 15.7249C27.8266 16.0982 27.696 16.4609 27.5813 16.8355C27.508 17.0742 27.3986 17.1248 27.1426 17.0222C26.2777 16.6504 25.4919 16.1164 24.828 15.4489C23.6854 14.3449 22.6534 13.1263 21.3654 12.1716C21.067 11.9511 20.7606 11.7416 20.4468 11.5436C19.1335 10.2676 20.6201 9.21967 20.9641 9.09567C21.3241 8.965 21.0881 8.51968 19.9254 8.52501C18.7628 8.53035 17.6988 8.91834 16.3428 9.43699C16.1413 9.51421 15.934 9.57529 15.7229 9.61966C14.4557 9.38091 13.1598 9.33506 11.8789 9.48366C9.36565 9.76365 7.35902 10.953 5.88305 12.9809C4.10975 15.4182 3.69243 18.1888 4.20308 21.0768C4.74041 24.122 6.29504 26.6433 8.683 28.6139C11.1603 30.6579 14.0122 31.6592 17.2668 31.4672C19.2428 31.3539 21.4441 31.0886 23.9254 28.9873C24.552 29.2993 25.208 29.4233 26.2986 29.5166C27.1386 29.5953 27.9466 29.4766 28.5719 29.3459C29.5519 29.1379 29.4839 28.23 29.1306 28.0646C26.2573 26.726 26.888 27.2713 26.3133 26.83C27.7746 25.102 29.9746 23.3074 30.8359 17.4928C30.9026 17.0302 30.8452 16.7395 30.8359 16.3662C30.8306 16.1395 30.8826 16.0502 31.1426 16.0249C31.8639 15.95 32.5637 15.7349 33.2025 15.3915C35.0638 14.3742 35.8158 12.7049 35.9931 10.7023C36.0198 10.3956 35.9878 10.081 35.6638 9.91965ZM19.4414 27.9433C16.6562 25.754 15.3055 25.0327 14.7482 25.0634C14.2256 25.0954 14.3202 25.6913 14.4349 26.0807C14.5549 26.4647 14.7109 26.7286 14.9295 27.066C15.0815 27.2886 15.1855 27.6206 14.7789 27.87C13.8816 28.4246 12.3229 27.6833 12.2496 27.6473C10.435 26.578 8.91632 25.1673 7.84834 23.2381C6.81637 21.3808 6.21638 19.3888 6.11771 17.2622C6.09105 16.7475 6.24171 16.5662 6.7537 16.4729C7.42583 16.3442 8.11451 16.3267 8.79233 16.4209C11.6349 16.8368 14.0536 18.1075 16.0828 20.1194C17.2402 21.2661 18.1161 22.6354 19.0188 23.974C19.9788 25.3953 21.0108 26.75 22.3254 27.8593C22.7894 28.2486 23.1587 28.5446 23.5134 28.7619C22.4441 28.8819 20.6601 28.9086 19.4414 27.9433ZM20.7748 19.3568C20.7745 19.2906 20.7904 19.2253 20.8211 19.1666C20.8517 19.1078 20.8962 19.0575 20.9507 19.0198C21.0052 18.9821 21.068 18.9583 21.1337 18.9503C21.1995 18.9424 21.2662 18.9505 21.3281 18.9741C21.407 19.0024 21.475 19.0546 21.5228 19.1235C21.5706 19.1923 21.5958 19.2743 21.5947 19.3581C21.5949 19.4123 21.5843 19.4659 21.5636 19.5159C21.5428 19.5659 21.5123 19.6113 21.4738 19.6494C21.4354 19.6875 21.3897 19.7176 21.3395 19.7378C21.2893 19.7581 21.2356 19.7682 21.1814 19.7675C21.1277 19.7676 21.0745 19.7571 21.0248 19.7365C20.9752 19.7158 20.9302 19.6855 20.8925 19.6473C20.8548 19.609 20.825 19.5636 20.805 19.5138C20.785 19.4639 20.7739 19.4105 20.7748 19.3568ZM24.9213 21.4848C24.6547 21.5928 24.3893 21.6861 24.1347 21.6981C23.7516 21.7114 23.3756 21.5918 23.0707 21.3594C22.7054 21.0528 22.4441 20.8821 22.3347 20.3488C22.297 20.0881 22.3042 19.823 22.3561 19.5648C22.4494 19.1288 22.3454 18.8488 22.0374 18.5955C21.7881 18.3875 21.4694 18.3302 21.1201 18.3302C21.0005 18.3232 20.8843 18.2875 20.7814 18.2262C20.6348 18.1542 20.5148 17.9728 20.6294 17.7488C20.6668 17.6768 20.8428 17.5008 20.8854 17.4688C21.3601 17.1995 21.9081 17.2875 22.4134 17.4902C22.8827 17.6822 23.2374 18.0342 23.748 18.5328C24.2694 19.1341 24.364 19.3008 24.6613 19.7515C24.896 20.1048 25.1093 20.4674 25.2547 20.8821C25.344 21.1421 25.2293 21.3541 24.9213 21.4848Z" />
  </svg>
);

const GroqIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M20.056 4.50022C14.0839 4.44597 9.20616 9.15015 9.15036 15.0106C9.09611 20.8726 13.8855 25.6621 19.8576 25.7163H23.6085V21.7391H20.056C16.3252 21.7825 13.2671 18.8468 13.2237 15.1827C13.1787 11.5216 16.1702 8.52086 19.901 8.47746H20.056C23.7868 8.47746 26.8108 11.4457 26.8216 15.1083V24.8809C26.8216 28.5109 23.8085 31.4683 20.1211 31.5132C18.3617 31.5007 16.6759 30.8049 15.42 29.5726L12.551 32.3905C14.5529 34.3571 17.239 35.4715 20.0451 35.4998H20.1877C26.0823 35.413 30.8175 30.7212 30.85 24.9351V14.8603C30.7059 9.0928 25.9165 4.50022 20.056 4.50022Z" />
  </svg>
);

const MistralIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M8.92783 8.88101H13.357V13.3088H17.7861V17.738H17.7835H22.2152V13.3088H26.6418V8.88101H31.0722V26.5949H35.5V31.0241H22.2139V26.5962H17.7861V22.1671H13.3557V26.5949L17.7861 26.5962V31.0241H4.5V26.5949H8.92783V8.88101ZM22.2139 26.5962H26.6418V22.1671H22.2152V26.5962H22.2139Z" />
  </svg>
);

const VercelIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M35.5 33.5949H4.5L20 6.40511L35.5 33.5949Z" />
  </svg>
);

const AzureIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M21.68 7.58398L11.296 29.68L4 29.6L12.144 15.584L21.68 7.58398ZM22.8 9.32798L36 32.416H11.584L26.464 29.76L18.672 20.496L22.8 9.32798Z" />
  </svg>
);

const CerebrasIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
    <path d="M22.9846 6.52999C19.4122 6.52999 15.9861 7.94913 13.46 10.4752C10.9339 13.0013 9.51474 16.4274 9.51474 19.9999C9.51474 23.5723 10.9339 26.9984 13.46 29.5245C15.9861 32.0506 19.4122 33.4698 22.9846 33.4698V35.4991C14.4238 35.4991 7.48535 28.5592 7.48535 19.9984C7.48535 11.4376 14.4224 4.49915 22.9832 4.49915V6.52854L22.9846 6.52999ZM29.868 11.8562C28.7978 10.9477 27.5586 10.2598 26.2216 9.83189C24.8846 9.40401 23.4761 9.24465 22.0773 9.36298C20.6785 9.48132 19.3169 9.875 18.0707 10.5214C16.8246 11.1678 15.7185 12.0542 14.8162 13.1295C13.9138 14.2049 13.2329 15.448 12.8126 16.7875C12.3923 18.1269 12.241 19.5362 12.3673 20.9343C12.4936 22.3324 12.895 23.6918 13.5485 24.9342C14.202 26.1767 15.0946 27.2777 16.1751 28.1739L14.87 29.7296C13.594 28.6594 12.5414 27.3482 11.7722 25.871C11.003 24.3939 10.5323 22.7797 10.3871 21.1206C10.2418 19.4615 10.4247 17.7901 10.9255 16.2017C11.4263 14.6134 12.235 13.1392 13.3055 11.8635C14.376 10.5875 15.6873 9.5348 17.1645 8.7656C18.6418 7.99639 20.2561 7.52572 21.9153 7.38045C23.5745 7.23517 25.2461 7.41815 26.8345 7.91893C28.423 8.41971 29.8973 9.22848 31.1732 10.2991L29.868 11.8562ZM26.6016 13.0788C24.7668 12.1311 22.6319 11.9464 20.6616 12.5649C18.6913 13.1834 17.045 14.5551 16.0809 16.3813C15.1169 18.2076 14.9132 20.3408 15.514 22.3165C16.1149 24.2923 17.4718 25.9508 19.2894 26.9311L18.3392 28.7273C16.0689 27.4824 14.3791 25.3948 13.6343 22.915C12.8896 20.4352 13.1498 17.762 14.3586 15.4723C15.5674 13.1826 17.628 11.46 20.0957 10.6762C22.5635 9.89232 25.2404 10.1101 27.5489 11.2826L26.6016 13.0788ZM22.9832 14.9865C21.6536 14.9865 20.3784 15.5147 19.4382 16.4549C18.498 17.3951 17.9698 18.6702 17.9698 19.9999C17.9698 21.3295 18.498 22.6047 19.4382 23.5449C20.3784 24.485 21.6536 25.0132 22.9832 25.0132V27.0441C21.1149 27.0441 19.3232 26.3019 18.0022 24.9809C16.6811 23.6598 15.939 21.8681 15.939 19.9999C15.939 18.1316 16.6811 16.3399 18.0022 15.0189C19.3232 13.6978 21.1149 12.9557 22.9832 12.9557V14.9865Z" />
    <path d="M24.8474 18.3138C24.6315 18.0812 24.3826 17.8816 24.1087 17.7213C23.8701 17.5796 23.5982 17.5036 23.3207 17.5011C22.9513 17.5011 22.621 17.5692 22.3299 17.7039C22.0485 17.8307 21.7956 18.0131 21.5865 18.2401C21.3774 18.4672 21.2164 18.7341 21.1131 19.025C21.0059 19.319 20.9538 19.6276 20.9538 19.939C20.9538 20.2548 21.0059 20.5619 21.1131 20.853C21.2172 21.1436 21.3786 21.4104 21.5876 21.6375C21.7966 21.8647 22.049 22.0476 22.3299 22.1756C22.6196 22.3103 22.9528 22.3783 23.3207 22.3783C23.6336 22.3783 23.9247 22.3117 24.1927 22.1828C24.465 22.0524 24.6997 21.8569 24.8808 21.615L26.225 23.0722C26.0222 23.275 25.7904 23.4503 25.5268 23.598C25.0392 23.8699 24.5086 24.0561 23.958 24.1484C23.7118 24.1861 23.4989 24.2064 23.3207 24.2064C22.7362 24.21 22.156 24.107 21.6085 23.9022C21.0909 23.7108 20.6174 23.4166 20.2165 23.0374C19.8178 22.6565 19.5004 22.1987 19.2836 21.6917C19.0481 21.1378 18.9306 20.5409 18.9389 19.939C18.9389 19.2959 19.0548 18.7121 19.2836 18.1863C19.5009 17.6793 19.8167 17.2216 20.215 16.8406C20.6177 16.4625 21.0914 16.1685 21.6085 15.9773C22.156 15.7725 22.7362 15.6694 23.3207 15.6731C23.8349 15.6731 24.352 15.7716 24.8735 15.9686C25.3964 16.1685 25.8658 16.4901 26.2409 16.9087L24.8474 18.3138Z" />
  </svg>
);

export type SubProviderIconBrand =
  | "ollama"
  | "unlid"
  | "openrouter"
  | "opencode"
  | "opencode-go"
  | "zai"
  | "github-copilot"
  | "anthropic"
  | "openai"
  | "google"
  | "xai"
  | "deepseek"
  | "groq"
  | "mistral"
  | "vercel"
  | "azure"
  | "cerebras"
  | "fallback";

export function resolveSubProviderBrand(
  subProviderKey: string,
  subProviderLabel?: string,
): SubProviderIconBrand {
  const candidates = [
    normalizeSubProviderKey(subProviderKey),
    ...(subProviderLabel ? [normalizeSubProviderKey(subProviderLabel)] : []),
  ];
  for (const key of candidates) {
    if (key === "opencode-go" || key.startsWith("opencode-go-")) return "opencode-go";
    if (key === "opencode" || key === "opencode-zen" || key === "opencode-api") return "opencode";
    if (key === "ollama" || key === "ollama-cloud" || key.startsWith("ollama-")) return "ollama";
    if (key === "unlid" || key.startsWith("unlid-")) return "unlid";
    if (key === "openrouter" || key.startsWith("openrouter-")) return "openrouter";
    if (key === "zai" || key === "zhipu" || key.startsWith("zai-") || key === "z-ai") return "zai";
    if (key === "github-copilot" || key.startsWith("github-copilot-")) return "github-copilot";
    if (key === "anthropic" || key === "claude") return "anthropic";
    if (key === "openai" || key === "codex" || key === "codex-subscription") return "openai";
    if (
      key === "google" ||
      key === "google-vertex" ||
      key === "vertex" ||
      key === "gemini" ||
      key.startsWith("google-")
    ) {
      return "google";
    }
    if (key === "xai" || key === "grok" || key === "grok-subscription") return "xai";
    if (key === "deepseek" || key.startsWith("deepseek-")) return "deepseek";
    if (key === "groq") return "groq";
    if (key === "mistral" || key.startsWith("mistral-")) return "mistral";
    if (key === "vercel" || key === "gateway" || key === "vercel-ai-gateway") return "vercel";
    if (key === "azure" || key.startsWith("azure-")) return "azure";
    if (key === "cerebras") return "cerebras";
  }
  return "fallback";
}

/** Tells OpenCode's own services apart by what follows the name: "OpenCode Go" is GO. */
function openCodeServiceTag(brand: SubProviderIconBrand, label: string): string | null {
  if (brand !== "opencode" && brand !== "opencode-go") return null;
  const suffix = label.match(/^opencode\s+(\w{2,3})$/i)?.[1];
  return suffix?.toUpperCase() ?? (brand === "opencode-go" ? "GO" : null);
}

function isSameBrandAsHarness(
  driverKind: ProviderDriverKind,
  brand: SubProviderIconBrand,
): boolean {
  if (driverKind === "opencode" && (brand === "opencode" || brand === "opencode-go")) return true;
  if (driverKind === "codex" && brand === "openai") return true;
  if (driverKind === "claudeAgent" && brand === "anthropic") return true;
  if (driverKind === "grok" && brand === "xai") return true;
  return false;
}

const SVG_BY_BRAND: Partial<Record<SubProviderIconBrand, Icon>> = {
  ollama: OllamaIcon,
  unlid: UnlidIcon,
  zai: ZaiIcon,
  "github-copilot": GitHubCopilotIcon,
  anthropic: AnthropicIcon,
  openai: OpenAI,
  google: GoogleIcon,
  deepseek: DeepSeekIcon,
  groq: GroqIcon,
  mistral: MistralIcon,
  vercel: VercelIcon,
  azure: AzureIcon,
  cerebras: CerebrasIcon,
};

function BrandGlyph({
  brand,
  label,
  className,
}: {
  readonly brand: SubProviderIconBrand;
  readonly label: string;
  readonly className?: string;
}) {
  if (brand === "openrouter") {
    return <ProviderPackageIcon icon={openRouterIcon} className={className} aria-hidden />;
  }
  if (brand === "xai") {
    return <ProviderPackageIcon icon={xaiIcon} className={className} aria-hidden />;
  }
  if (brand === "opencode" || brand === "opencode-go") {
    const icon = providerClients.get(ProviderDriverKind.make("opencode"))?.icon;
    if (icon) {
      return <ProviderPackageIcon icon={icon} className={className} aria-hidden />;
    }
  }
  const SvgComponent = SVG_BY_BRAND[brand];
  if (SvgComponent) {
    return <SvgComponent className={cn("shrink-0 text-foreground", className)} aria-hidden />;
  }
  const [firstGlyph, ...restGlyphs] = providerInstanceGlyphs(providerInstanceInitials(label));
  return (
    <span
      className={cn(
        "@container relative flex size-5 shrink-0 items-center justify-center rounded-md border bg-card text-4xs font-semibold leading-none text-foreground",
        className,
      )}
      aria-hidden
    >
      {firstGlyph}
      <span className="@max-[1.1rem]:hidden">{restGlyphs.join("")}</span>
    </span>
  );
}

export const SubProviderIcon = memo(function SubProviderIcon(props: {
  readonly subProviderKey: string;
  readonly subProviderLabel: string;
  readonly driverKind: ProviderDriverKind;
  readonly harnessDisplayName: string;
  readonly harnessAccentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly showHarnessBadge?: boolean;
  readonly size?: "default" | "compact";
  readonly className?: string;
  readonly iconClassName?: string;
  readonly indicatorBackground?: string;
  readonly svgProps?: SVGProps<SVGSVGElement>;
}) {
  const brand = resolveSubProviderBrand(props.subProviderKey, props.subProviderLabel);
  const compact = props.size === "compact";
  const indicatorBackground = props.indicatorBackground ?? "var(--card)";
  const serviceTag = openCodeServiceTag(brand, props.subProviderLabel);
  const showHarnessBadge =
    props.showHarnessBadge === true &&
    serviceTag === null &&
    !isSameBrandAsHarness(props.driverKind, brand);
  // Local Ollama shares the logo. Compact icons sit beside the provider's name instead.
  const showCloudBadge =
    !compact &&
    !showHarnessBadge &&
    normalizeSubProviderKey(props.subProviderKey) === "ollama-cloud";

  return (
    <span
      data-sub-provider-icon={brand}
      className={cn(
        "relative isolate z-30 inline-flex shrink-0 items-center justify-center overflow-visible",
        props.className,
      )}
    >
      <BrandGlyph
        brand={brand}
        label={props.subProviderLabel}
        className={cn(compact ? "size-3.5" : "size-5", "shrink-0", props.iconClassName)}
      />
      {serviceTag ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute z-10 flex items-center justify-center rounded-xs bg-foreground px-0.5 font-bold uppercase leading-none text-background",
            compact
              ? "right-[-0.1875rem] bottom-[-0.1875rem] text-5xs"
              : "right-[-0.25rem] bottom-[-0.25rem] text-4xs",
          )}
          style={{ boxShadow: `0 0 0 1.5px ${indicatorBackground}` }}
        >
          {serviceTag}
        </span>
      ) : null}
      {showCloudBadge ? (
        <span
          aria-hidden
          className="pointer-events-none absolute right-[-0.25rem] bottom-[-0.25rem] z-10 flex size-3 items-center justify-center rounded-full bg-foreground text-background"
          style={{ boxShadow: `0 0 0 1.5px ${indicatorBackground}` }}
        >
          <CloudIcon className="size-2 fill-current" />
        </span>
      ) : null}
      {showHarnessBadge ? (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute z-10 flex items-center justify-center rounded-full border bg-card text-foreground shadow-sm",
            compact
              ? "right-[-0.25rem] bottom-[-0.25rem] size-2.5"
              : "right-[-0.25rem] bottom-[-0.25rem] size-3",
          )}
          style={{ borderColor: indicatorBackground }}
        >
          <ProviderInstanceIcon
            driverKind={props.driverKind}
            displayName={props.harnessDisplayName}
            accentColor={props.harnessAccentColor}
            acpRegistryAgentId={props.acpRegistryAgentId}
            acpRegistryIconUrl={props.acpRegistryIconUrl}
            iconClassName={compact ? "size-1.5" : "size-2"}
            className="size-full"
          />
        </span>
      ) : null}
    </span>
  );
});
