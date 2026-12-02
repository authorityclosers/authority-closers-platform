import { associationAnswer } from "../../native-associations";

export function GET(request: Request) {
  return associationAnswer(request, "android");
}
